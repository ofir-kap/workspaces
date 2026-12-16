#!/usr/bin/env python3
"""Collect everything a review needs about one PR. No judgement, no AI.

A review is written in two passes. The first reads the code only, so this script writes two things:

  code.json            the diff and nothing that says what the PR is meant to do
  conventions/         the repository's own rule files that apply to the changed paths, as they are on the base branch
  .sealed/bundle.b64   everything else (title, description, labels, comments, other reviews), packed

`open_context.py` writes context.json from the last, and only once the first-pass draft is saved.
`--open` writes context.json straight away, for a chat that needs it back after the machine was replaced.
The organisation's settings (default repository, bot names, path groups, rule file names) are in ../config.json.
"""
import argparse
import base64
import gzip
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from lib import COMMENT, config, load, patch_lines, short  # noqa: E402

CFG = config()
JIRA = re.compile(r"\b([A-Z][A-Z0-9]+-\d+)\b")
BOT = re.compile(CFG["bot_login"])
BOT_MARKS = [re.compile(p, re.I) for p in CFG["bot_comment_marks"]]
APPENDIX = [re.compile(p, re.I | re.M) for p in CFG["description_bot_marks"]]
SECTION = re.compile(r"^##\s+(.+?)\s*$", re.M)
GROUPS = [(name, re.compile(pattern)) for name, pattern in CFG["file_groups"]]
THREADS_QUERY = ("query($o:String!,$n:String!,$p:Int!,$c:String){repository(owner:$o,name:$n){pullRequest(number:$p){"
                 "reviewThreads(first:100,after:$c){pageInfo{hasNextPage endCursor} nodes{isResolved isOutdated "
                 "comments(first:1){nodes{databaseId}}}}}}}")


def gh(path: str) -> object:
    out = subprocess.run(["gh", "api", path], capture_output=True, text=True)
    if out.returncode != 0:
        sys.exit(f"gh api {path} failed: {out.stderr.strip()[:300]}")
    return json.loads(out.stdout)


def pages(path: str) -> list:
    items, page = [], 1
    while True:
        batch = gh(f"{path}{'&' if '?' in path else '?'}per_page=100&page={page}")
        items.extend(batch)
        if len(batch) < 100:
            return items
        page += 1


def git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], capture_output=True, text=True)


def is_bot(login: str) -> bool:
    return bool(BOT.search(login))


def bot_written(body: str | None) -> bool:
    """Some bots post under a person's account and mark their comments."""
    return any(m.search(body or "") for m in BOT_MARKS)


def group(path: str) -> str:
    return next((name for name, pattern in GROUPS if pattern.search(path)), "core")


def split_description(body: str) -> tuple[str, str]:
    """The author's own text, and whatever a bot appended to the description after it."""
    cuts = [m.start() for m in (p.search(body) for p in APPENDIX) if m]
    cut = min(cuts) if cuts else len(body)
    return body[:cut].rstrip(), body[cut:].strip()


def template(body: str) -> dict[str, str]:
    """The PR template's own sections, from the author's part of the description."""
    body = COMMENT.sub("", body or "")
    marks = list(SECTION.finditer(body))
    out: dict[str, str] = {}
    for i, m in enumerate(marks):
        key = CFG["description_sections"].get(m.group(1).strip().lower())
        if key:
            out[key] = body[m.end():marks[i + 1].start() if i + 1 < len(marks) else len(body)].strip()[:4000]
    return out


def unquoted(body: str | None) -> str:
    """A quoted line that names the reviewer is not a mention."""
    return "\n".join(l for l in (body or "").splitlines() if not l.lstrip().startswith(">"))


def thread_states(repo: str, pr: int) -> tuple[dict[int, dict], str]:
    """Whether each thread is resolved or outdated, keyed by the id of its first comment. GitHub's REST answers do not
    say; the configured endpoint does where it exists, and GitHub's GraphQL does everywhere else."""
    marks: dict[int, dict] = {}
    endpoint = CFG.get("thread_state_endpoint")
    if endpoint:
        r = subprocess.run(["gh", "api", endpoint.format(repo=repo, pr=pr)], capture_output=True, text=True)
        if r.returncode == 0:
            try:
                for th in json.loads(r.stdout):
                    for cid in th.get("comment_ids") or []:
                        marks[cid] = {"resolved": bool(th.get("resolved")), "outdated": bool(th.get("outdated"))}
                return marks, "endpoint"
            except (ValueError, AttributeError, TypeError):
                marks = {}
    owner, name = repo.split("/")
    cursor = None
    while True:
        cmd = ["gh", "api", "graphql", "-f", f"query={THREADS_QUERY}", "-f", f"o={owner}", "-f", f"n={name}", "-F", f"p={pr}"]
        r = subprocess.run(cmd + (["-f", f"c={cursor}"] if cursor else []), capture_output=True, text=True)
        try:
            page = json.loads(r.stdout)["data"]["repository"]["pullRequest"]["reviewThreads"] if r.returncode == 0 else None
        except (ValueError, KeyError, TypeError):
            page = None
        if page is None:
            return {}, "unknown"
        for node in page["nodes"]:
            first = (node["comments"]["nodes"] or [{}])[0].get("databaseId")
            if first:
                marks[first] = {"resolved": bool(node["isResolved"]), "outdated": bool(node["isOutdated"])}
        if not page["pageInfo"]["hasNextPage"]:
            return marks, "graphql"
        cursor = page["pageInfo"]["endCursor"]


def conventions(base_sha: str, base_ref: str, files: list[dict], out: Path) -> list[dict] | None:
    """The rule files (config: convention_files) on the path from the repository root to each changed file, as they are
    on the base branch. A rule file this PR edits is still read from the base: the edit is something to review."""
    if git("cat-file", "-e", f"{base_sha}^{{commit}}").returncode != 0:
        git("fetch", "--quiet", "origin", base_sha)
        if git("cat-file", "-e", f"{base_sha}^{{commit}}").returncode != 0:
            git("fetch", "--quiet", "origin", base_ref)
    listing = git("ls-tree", "-r", base_sha)
    if listing.returncode != 0:
        return None
    names = set(CFG["convention_files"])
    # Each line is "<mode> <type> <sha>\t<path>". Mode 120000 is a link to another file, which is listed by itself.
    entries = [line.split("\t", 1) for line in listing.stdout.splitlines() if "\t" in line]
    rules = [p for meta, p in entries if p.rsplit("/", 1)[-1] in names and not meta.startswith("120000")]
    changed = {f["path"] for f in files}
    found = []
    for rule in rules:
        folder = rule.rsplit("/", 1)[0] + "/" if "/" in rule else ""
        covers = sum(1 for p in changed if p.startswith(folder))
        if not covers:
            continue
        text = git("show", f"{base_sha}:{rule}")
        if text.returncode != 0:
            continue
        target = out / "conventions" / rule
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text.stdout)
        found.append({"path": rule, "copy": f"conventions/{rule}", "covers_changed_files": covers, "changed_in_this_pr": rule in changed})
    return sorted(found, key=lambda r: r["path"].count("/"))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("pr", type=int)
    ap.add_argument("--kind", default="review", choices=["review", "refresh", "reply", "ask"])
    ap.add_argument("--repo", default=CFG["main_repo"])
    ap.add_argument("--main-repo", default=CFG["main_repo"], help="PRs of this repository are stored under their number alone")
    ap.add_argument("--me", required=True, help="GitHub login of the reviewer this desk belongs to")
    ap.add_argument("--dir", default="/tmp/review-desk")
    ap.add_argument("--checkout", action="store_true", help="check out the PR head, detached, in the current repo")
    ap.add_argument("--open", action="store_true", help="write context.json straight away, without a first-pass draft")
    ap.add_argument("--full", action="store_true", help="review the whole PR even though the reviewer has reviewed it before")
    a = ap.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", a.repo):
        sys.exit(f"--repo must look like owner/name, got {a.repo!r}")
    doc_id = str(a.pr) if a.repo.lower() == a.main_repo.lower() else a.repo.replace("/", "~") + f"~{a.pr}"
    base, me = f"repos/{a.repo}", a.me
    pr = gh(f"{base}/pulls/{a.pr}")
    reviews = pages(f"{base}/pulls/{a.pr}/reviews")
    commits = pages(f"{base}/pulls/{a.pr}/commits")
    inline = pages(f"{base}/pulls/{a.pr}/comments")
    convo = pages(f"{base}/issues/{a.pr}/comments")
    timeline = pages(f"{base}/issues/{a.pr}/timeline")
    files = pages(f"{base}/pulls/{a.pr}/files")

    threads: dict[int, list] = {}
    for c in sorted(inline, key=lambda c: c["created_at"]):
        threads.setdefault(c.get("in_reply_to_id") or c["id"], []).append(c)
    mine = [r for r in reviews if r["user"]["login"] == me and r["state"] != "PENDING"]
    last = mine[-1] if mine else None
    shas = [c["sha"] for c in commits]
    since = shas[shas.index(last["commit_id"]) + 1:] if last and last["commit_id"] in shas else []
    asked = [e["created_at"] for e in timeline
             if e.get("event") == "review_requested" and (e.get("requested_reviewer") or {}).get("login") == me]
    my_times = [r["submitted_at"] for r in mine] + [c["created_at"] for c in inline + convo if c["user"]["login"] == me]
    my_last_activity = max(my_times) if my_times else ""

    def thread_view(root: int, cs: list) -> dict:
        # `mine` is a thread the reviewer started: their own point. One they only answered in is someone else's point.
        return {"root": root, "path": cs[0]["path"], "line": cs[0].get("line") or cs[0].get("original_line"),
                "url": cs[0]["html_url"], "mine": cs[0]["user"]["login"] == me,
                "joined": any(c["user"]["login"] == me for c in cs),
                "started_by": cs[0]["user"]["login"], "bot": is_bot(cs[0]["user"]["login"]) or bot_written(cs[0]["body"]),
                "last_by": cs[-1]["user"]["login"], "last_at": cs[-1]["created_at"],
                "comments": [{"id": c["id"], "by": c["user"]["login"], "at": c["created_at"], "url": c["html_url"],
                              "body": c["body"]} for c in cs]}

    tv = [thread_view(r, cs) for r, cs in threads.items()]
    marks, thread_state = thread_states(a.repo, a.pr)
    for t_ in tv:
        m = marks.get(t_["root"])
        t_["resolved"] = m["resolved"] if m else None      # None: not known
        t_["outdated"] = m["outdated"] if m else None
    needs_reply = []
    for t in tv:
        my_last = max((c["at"] for c in t["comments"] if c["by"] == me), default="")
        # A thread that was resolved after the answer needs no reply from the reviewer.
        if t.get("resolved") is True:
            continue
        if t["joined"] and t["last_by"] != me and not is_bot(t["last_by"]) and not bot_written(t["comments"][-1]["body"]) and t["last_at"] > my_last:
            c = t["comments"][-1]
            needs_reply.append({"comment_id": c["id"], "where": "thread", "path": t["path"], "line": t["line"],
                                "url": c["url"], "from": c["by"], "excerpt": short(c["body"], 400)})
    for c in convo:
        login = c["user"]["login"]
        if login != me and not is_bot(login) and not bot_written(c["body"]) and f"@{me}" in unquoted(c["body"]) and c["created_at"] > my_last_activity:
            needs_reply.append({"comment_id": c["id"], "where": "conversation", "url": c["html_url"], "from": login,
                                "excerpt": short(c["body"], 400)})

    out = Path(a.dir)
    out.mkdir(parents=True, exist_ok=True)
    sealed = out / ".sealed"
    sealed.mkdir(exist_ok=True)
    # Whether this work directory has already had this PR's description and comments open. A first pass written by
    # the same session afterwards is not blind, and the review says so.
    seen = doc_id in ((load(sealed / "seen.json") or {}).get("opened") or [])
    # Left over from an earlier job in this session: a draft or an opened bundle must never carry over to a new head.
    for stale in ("bundle.json", "context.json", "code.json", "draft.json", "draft_sealed.json", "review.json", "since.patch"):
        (out / stale).unlink(missing_ok=True)

    checkout, checkout_dir = "not requested", None
    if a.checkout:
        for step in (["fetch", "--quiet", "origin", f"pull/{a.pr}/head"], ["checkout", "--quiet", "--detach", "FETCH_HEAD"]):
            r = git(*step)
            if r.returncode != 0:
                sys.exit(f"checkout of the PR head failed: {r.stderr.strip()[:200]}")
        checkout, checkout_dir = "ok", os.getcwd()

    # What changed since the reviewer's last review, in the PR's own files, when the history still holds that commit.
    # Limited to those files so that a merge of the base branch does not drag unrelated changes in.
    since_patch = None
    if a.checkout and last:
        r = git("diff", f"{last['commit_id']}..FETCH_HEAD", "--", *[f["filename"] for f in files])
        if r.returncode == 0:
            (out / "since.patch").write_text(r.stdout)
            since_patch = "since.patch"

    # What the first pass covers: only what changed since the reviewer's last review, when there is such a change
    # to read and a whole fresh review was not asked for. Everything else is a review of the whole PR.
    changed_since = bool(since_patch and (out / since_patch).read_text().strip())
    scope = "since" if last and changed_since and not a.full else "full"

    file_rows = [{"path": f["filename"], "status": f["status"], "additions": f["additions"], "deletions": f["deletions"],
                  "group": group(f["filename"]), "patch": f.get("patch"),
                  # GitHub leaves the diff out of its answer when it is too large: the file has to be read in the checkout.
                  "no_patch": f.get("patch") is None and bool(f["additions"] or f["deletions"]),
                  "commentable": sorted(patch_lines(f.get("patch")))} for f in files]
    rules = conventions(pr["base"]["sha"], pr["base"]["ref"], file_rows, out) if a.checkout else None

    author_text, appendix = split_description(pr["body"] or "")
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    bundle = {
        "repo": a.repo, "doc_id": doc_id, "me": me, "pr": a.pr, "url": pr["html_url"], "title": pr["title"], "body": pr["body"] or "",
        "description_author": author_text, "description_appendix": appendix,
        "template": template(author_text), "labels": [l["name"] for l in pr["labels"]],
        "author": pr["user"]["login"], "state": pr["state"], "draft": pr["draft"], "merged": pr["merged"],
        "base": pr["base"]["ref"], "base_sha": pr["base"]["sha"], "head": pr["head"]["ref"], "head_sha": pr["head"]["sha"],
        "stacked_on": None if pr["base"]["ref"] in CFG["trunk_branches"] else pr["base"]["ref"],
        "jira": sorted(set(JIRA.findall(pr["title"]))),
        "size": {"additions": pr["additions"], "deletions": pr["deletions"], "files": pr["changed_files"]},
        "requested_reviewers": [u["login"] for u in pr["requested_reviewers"]],
        "requested_from_me_at": asked[-1] if asked else None,
        "my_last_review": last and {"state": last["state"], "at": last["submitted_at"], "commit": last["commit_id"]},
        "commits_since_my_review": since, "since_patch": since_patch, "kind": "rereview" if last else "review", "scope": scope, "requested_kind": a.kind,
        "checkout": checkout, "checkout_dir": checkout_dir, "conventions": rules, "context_seen": seen, "thread_state": thread_state,
        "files": file_rows,
        "reviews": [{"id": r["id"], "by": r["user"]["login"], "bot": is_bot(r["user"]["login"]), "bot_written": bot_written(r.get("body")),
                     "state": r["state"], "at": r.get("submitted_at"), "commit": r["commit_id"], "url": r.get("html_url"),
                     "body": r.get("body") or ""} for r in reviews if r["state"] != "PENDING"],
        "threads": tv,
        "conversation": [{"id": c["id"], "by": c["user"]["login"], "bot": is_bot(c["user"]["login"]), "bot_written": bot_written(c["body"]),
                          "at": c["created_at"], "url": c["html_url"], "body": c["body"] or ""} for c in convo],
        "needs_my_reply": needs_reply,
    }
    code = {k: bundle[k] for k in ("repo", "doc_id", "pr", "state", "merged", "base", "base_sha", "head_sha", "size", "kind", "scope",
                                   "requested_kind", "checkout", "checkout_dir", "commits_since_my_review", "since_patch",
                                   "conventions", "context_seen", "files")}
    code["note"] = ("Code only. The PR's title, description, labels, branch name, comments and other reviews are sealed "
                    "until the first-pass draft is saved. Do not look them up another way. A file with no_patch has a diff too "
                    f"large for GitHub's answer: read it with `git diff {pr['base']['sha'][:12]}...HEAD -- <path>`.")
    (out / "code.json").write_text(json.dumps(code, indent=1))
    (sealed / "bundle.b64").write_bytes(base64.b64encode(gzip.compress(json.dumps(bundle).encode())))
    if a.open:
        from open_context import context_of
        (out / "context.json").write_text(json.dumps(context_of(bundle), indent=1))
        (sealed / "seen.json").write_text(json.dumps({"opened": sorted(set((load(sealed / "seen.json") or {}).get("opened") or []) | {doc_id})}))
    # The Claude session this run happens in, so the Review Desk page can link to it for a chat about the review.
    session = re.sub(r"^cse_", "session_", os.environ.get("CLAUDE_CODE_REMOTE_SESSION_ID", ""))
    session = session if re.fullmatch(r"session_[A-Za-z0-9]{8,60}", session) else None
    (out / "run.json").write_text(json.dumps({"pr": a.pr, "repo": a.repo, "doc_id": doc_id, "kind": a.kind, "status": "running",
                                              "head_sha": bundle["head_sha"], "started_at": now, "session": session}))
    print(json.dumps({"pr": a.pr, "doc_id": doc_id, "kind": bundle["kind"], "scope": scope, "head_sha": bundle["head_sha"], "files": len(files),
                      "no_patch": [f["path"] for f in file_rows if f["no_patch"]], "conventions": [r["path"] for r in rules or []],
                      "needs_my_reply": len(needs_reply), "checkout": checkout, "thread_state": thread_state, "dir": str(out),
                      "next": "context.json is open" if a.open else "run guard.py, then the first pass writes draft.json"}))


if __name__ == "__main__":
    main()
