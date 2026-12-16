#!/usr/bin/env python3
"""Collect everything a review needs about one PR. No judgement, no AI.

A review is written in two passes. The first reads the code only, so this script writes two things:

  code.json            the diff and nothing that says what the PR is meant to do
  .sealed/bundle.b64   everything else (title, description, labels, comments, other reviews), packed

`open_context.py` unpacks the second into bundle.json and context.json, and only once the first-pass
draft is saved. `--open` skips the seal, for a chat that needs the bundle back after the machine was replaced.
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

JIRA = re.compile(r"\b([A-Z][A-Z0-9]+-\d+)\b")
BOT = re.compile(r"(\[bot\]|-bot)$")
SECTION = re.compile(r"^##\s+(.+?)\s*$", re.M)
COMMENT = re.compile(r"<!--.*?-->", re.S)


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


def is_bot(login: str) -> bool:
    return bool(BOT.search(login))


def group(path: str) -> str:
    name = path.rsplit("/", 1)[-1]
    if "/tests/" in path or name.startswith("test_") or name == "conftest.py":
        return "tests"
    if name.endswith((".md", ".rst")) or path.startswith("src/docs/"):
        return "docs"
    if name.endswith((".lock", "baseline.json", ".snap")) or "/resources/" in path:
        return "mechanical"
    if path.startswith(("manifests/", "environment/", ".github/")):
        return "infra"
    return "core"


def right_lines(patch: str | None) -> dict[int, str]:
    """New-file line number -> text, for every line GitHub accepts an inline comment on."""
    lines: dict[int, str] = {}
    n = 0
    for raw in (patch or "").splitlines():
        m = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)", raw)
        if m:
            n = int(m.group(1))
        elif raw.startswith("-") or raw.startswith("\\"):
            continue
        elif n:
            lines[n] = raw[1:]
            n += 1
    return lines


TEMPLATE = {"what changed": "what_changed", "what the reviewer should notice": "reviewer_should_notice",
            "reversibility": "reversibility", "how to verify in production": "how_to_verify"}


def template(body: str) -> dict[str, str]:
    """The PR template's own sections only; anything a bot appended is left out."""
    body = COMMENT.sub("", body or "")
    marks = list(SECTION.finditer(body))
    out: dict[str, str] = {}
    for i, m in enumerate(marks):
        key = TEMPLATE.get(m.group(1).strip().lower())
        if key:
            out[key] = body[m.end():marks[i + 1].start() if i + 1 < len(marks) else len(body)].strip()[:4000]
    rev = out.get("reversibility", "")
    for field in ("class", "recovery"):
        hit = re.search(rf"^\s*{field}:\s*(.+)$", rev, re.M)
        out[f"reversibility_{field}"] = hit.group(1).strip() if hit else ""
    return out


BOT_MARK = re.compile(r"^\s*<!--\s*[\w-]*bot[\w-]*", re.I)
BOT_SIGN = re.compile(r"\*\*[\w-]*bot \(AI", re.I)


def bot_written(body: str | None) -> bool:
    """Some bots post under a person's account and mark their comments."""
    return bool(BOT_MARK.search(body or "") or BOT_SIGN.search(body or ""))


def unquoted(body: str | None) -> str:
    """A quoted line that names the reviewer is not a mention."""
    return "\n".join(l for l in (body or "").splitlines() if not l.lstrip().startswith(">"))


def short(text: str | None, n: int = 280) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= n else text[: n - 1] + "…"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("pr", type=int)
    ap.add_argument("--kind", default="review", choices=["review", "refresh", "reply", "ask"])
    ap.add_argument("--repo", default="wenrixai/wenrix")
    ap.add_argument("--main-repo", default="wenrixai/wenrix", help="PRs of this repository are stored under their number alone")
    ap.add_argument("--me", required=True, help="GitHub login of the reviewer this desk belongs to")
    ap.add_argument("--dir", default="/tmp/review-desk")
    ap.add_argument("--checkout", action="store_true", help="check out the PR head, detached, in the current repo")
    ap.add_argument("--open", action="store_true", help="write bundle.json straight away instead of sealing it")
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
        return {"root": root, "path": cs[0]["path"], "line": cs[0].get("line") or cs[0].get("original_line"),
                "url": cs[0]["html_url"], "mine": any(c["user"]["login"] == me for c in cs),
                "started_by": cs[0]["user"]["login"], "bot": is_bot(cs[0]["user"]["login"]),
                "last_by": cs[-1]["user"]["login"], "last_at": cs[-1]["created_at"],
                "comments": [{"id": c["id"], "by": c["user"]["login"], "at": c["created_at"], "url": c["html_url"],
                              "body": c["body"]} for c in cs]}

    tv = [thread_view(r, cs) for r, cs in threads.items()]
    # Whether a thread is resolved or outdated is not in GitHub's REST answers; this endpoint adds it where it exists.
    state = subprocess.run(["gh", "api", f"{base}/pulls/{a.pr}/ccr/review_threads"], capture_output=True, text=True)
    marks: dict[int, dict] = {}
    if state.returncode == 0:
        try:
            for th in json.loads(state.stdout):
                for cid in th.get("comment_ids") or []:
                    marks[cid] = th
        except (ValueError, AttributeError):
            marks = {}
    for t_ in tv:
        m = marks.get(t_["root"])
        t_["resolved"] = bool(m["resolved"]) if m else None      # None: not known
        t_["outdated"] = bool(m.get("outdated")) if m else None
    needs_reply = []
    for t in tv:
        my_last = max((c["at"] for c in t["comments"] if c["by"] == me), default="")
        # A thread that was resolved after the answer needs no reply from the reviewer.
        if t.get("resolved") is True:
            continue
        if t["mine"] and t["last_by"] != me and not is_bot(t["last_by"]) and not bot_written(t["comments"][-1]["body"]) and t["last_at"] > my_last:
            c = t["comments"][-1]
            needs_reply.append({"comment_id": c["id"], "where": "thread", "path": t["path"], "line": t["line"],
                                "url": c["url"], "from": c["by"], "excerpt": short(c["body"], 400)})
    for c in convo:
        login = c["user"]["login"]
        if login != me and not is_bot(login) and not bot_written(c["body"]) and f"@{me}" in unquoted(c["body"]) and c["created_at"] > my_last_activity:
            needs_reply.append({"comment_id": c["id"], "where": "conversation", "url": c["html_url"], "from": login,
                                "excerpt": short(c["body"], 400)})

    checkout = "not requested"
    if a.checkout:
        steps = [["git", "fetch", "--quiet", "origin", f"pull/{a.pr}/head"], ["git", "checkout", "--quiet", "--detach", "FETCH_HEAD"]]
        for step in steps:
            r = subprocess.run(step, capture_output=True, text=True)
            if r.returncode != 0:
                sys.exit(f"checkout of the PR head failed: {r.stderr.strip()[:200]}")
        else:
            checkout = "ok"

    # What changed since the reviewer's last review, as one patch file, when the history still holds that commit.
    since_patch = None
    if a.checkout and last:
        r = subprocess.run(["git", "diff", f"{last['commit_id']}..FETCH_HEAD"], capture_output=True, text=True)
        if r.returncode == 0:
            Path(a.dir).mkdir(parents=True, exist_ok=True)
            (Path(a.dir) / "since.patch").write_text(r.stdout)
            since_patch = "since.patch"

    # What the first pass covers: only what changed since the reviewer's last review, when there is such a change
    # to read and a whole fresh review was not asked for. Everything else is a review of the whole PR.
    changed_since = bool(since_patch and (Path(a.dir) / since_patch).read_text().strip())
    scope = "since" if last and changed_since and not a.full else "full"

    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    bundle = {
        "repo": a.repo, "doc_id": doc_id, "me": me, "pr": a.pr, "url": pr["html_url"], "title": pr["title"], "body": pr["body"] or "",
        "template": template(pr["body"] or ""), "labels": [l["name"] for l in pr["labels"]],
        "author": pr["user"]["login"], "state": pr["state"], "draft": pr["draft"], "merged": pr["merged"],
        "base": pr["base"]["ref"], "head": pr["head"]["ref"], "head_sha": pr["head"]["sha"],
        "stacked_on": None if pr["base"]["ref"] in ("develop", "main", "master") else pr["base"]["ref"],
        "jira": sorted(set(JIRA.findall(pr["title"]))),
        "size": {"additions": pr["additions"], "deletions": pr["deletions"], "files": pr["changed_files"]},
        "requested_reviewers": [u["login"] for u in pr["requested_reviewers"]],
        "requested_from_me_at": asked[-1] if asked else None,
        "my_last_review": last and {"state": last["state"], "at": last["submitted_at"], "commit": last["commit_id"]},
        "commits_since_my_review": since, "since_patch": since_patch, "kind": "rereview" if last else "review", "scope": scope, "requested_kind": a.kind,
        "checkout": checkout,
        "files": [{"path": f["filename"], "status": f["status"], "additions": f["additions"], "deletions": f["deletions"],
                   "group": group(f["filename"]), "patch": f.get("patch"),
                   "commentable": sorted(right_lines(f.get("patch")))} for f in files],
        "reviews": [{"by": r["user"]["login"], "bot": is_bot(r["user"]["login"]), "state": r["state"],
                     "at": r.get("submitted_at"), "commit": r["commit_id"]} for r in reviews],
        "threads": tv,
        "conversation": [{"id": c["id"], "by": c["user"]["login"], "bot": is_bot(c["user"]["login"]), "at": c["created_at"],
                          "url": c["html_url"], "body": c["body"]} for c in convo],
        "needs_my_reply": needs_reply,
    }
    out = Path(a.dir)
    out.mkdir(parents=True, exist_ok=True)
    # Left over from an earlier job in this session: a draft or an opened bundle must never carry over to a new head.
    for stale in ("bundle.json", "context.json", "code.json", "draft.json", "draft_sealed.json", "review.json"):
        (out / stale).unlink(missing_ok=True)
    code = {k: bundle[k] for k in ("repo", "doc_id", "pr", "base", "head_sha", "size", "kind", "scope", "requested_kind", "checkout",
                                   "commits_since_my_review", "since_patch", "files")}
    code["note"] = ("Code only. The PR's title, description, labels, branch name, comments and other reviews are sealed "
                    "until the first-pass draft is saved. Do not look them up another way.")
    (out / "code.json").write_text(json.dumps(code, indent=1))
    sealed = out / ".sealed"
    sealed.mkdir(exist_ok=True)
    (sealed / "bundle.b64").write_bytes(base64.b64encode(gzip.compress(json.dumps(bundle).encode())))
    if a.open:
        (out / "bundle.json").write_text(json.dumps(bundle, indent=1))
    # The Claude session this run happens in, so the Review Desk page can link to it for a chat about the review.
    session = re.sub(r"^cse_", "session_", os.environ.get("CLAUDE_CODE_REMOTE_SESSION_ID", ""))
    session = session if re.fullmatch(r"session_[A-Za-z0-9]{8,60}", session) else None
    (out / "run.json").write_text(json.dumps({"pr": a.pr, "repo": a.repo, "doc_id": doc_id, "kind": a.kind, "status": "running",
                                              "head_sha": bundle["head_sha"], "started_at": now, "session": session}))
    print(json.dumps({"pr": a.pr, "doc_id": doc_id, "kind": bundle["kind"], "head_sha": bundle["head_sha"], "files": len(files),
                      "needs_my_reply": len(needs_reply), "checkout": checkout, "dir": str(out),
                      "next": "bundle.json is open" if a.open else "read code.json, write draft.json, then run open_context.py"}))


if __name__ == "__main__":
    main()
