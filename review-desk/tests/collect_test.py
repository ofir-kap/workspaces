#!/usr/bin/env python3
"""Checks collect.py against a made-up PR: a real local git repository, and a stand-in for the `gh` command that
answers from canned files. No network, no GitHub, no AI. Prints PASS/FAIL per case and exits 1 when any case fails.

Run:  python3 review-desk/tests/collect_test.py
"""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent / "skill" / "review-desk" / "scripts"
results: list[bool] = []
ME, AUTHOR = "sam-r", "dana-k"

FAKE_GH = '''#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
fx = json.load(open(os.environ["GH_FIXTURES"]))
if args[:2] == ["api", "graphql"]:
    print(json.dumps(fx["graphql"])); sys.exit(0)
path = args[1].split("?")[0]
if path not in fx:
    sys.stderr.write("HTTP 404: " + path); sys.exit(1)
page = int((args[1].split("page=")[-1]) if "page=" in args[1] else 1)
print(json.dumps(fx[path] if not isinstance(fx[path], list) or page == 1 else []))
'''


def check(name: str, ok: object, detail: object = "") -> None:
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else "  " + str(detail)[:500]))


def sh(cwd: Path, *cmd: str) -> str:
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, env={**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
                                                                          "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"})
    if r.returncode != 0:
        sys.exit(f"{' '.join(cmd)} failed: {r.stderr}")
    return r.stdout.strip()


def write(root: Path, path: str, text: str) -> None:
    (root / path).parent.mkdir(parents=True, exist_ok=True)
    (root / path).write_text(text)


def main() -> None:
    top = Path(tempfile.mkdtemp(prefix="rd-collect-"))
    origin, work, out = top / "origin", top / "work", top / "out"
    origin.mkdir()
    sh(origin, "git", "init", "-q", "-b", "develop")
    write(origin, "AGENTS.md", "# Rules\nNo sync I/O.\n")
    write(origin, "src/fares/AGENTS.md", "# Fares\nRaise FareError, never ValueError.\n")
    write(origin, "src/other/AGENTS.md", "# Other\nNot for fares.\n")
    write(origin, "src/fares/pick.py", "def pick(coupons):\n    return coupons[0]\n")
    write(origin, "src/other/unrelated.py", "x = 1\n")
    os.symlink("AGENTS.md", origin / "CLAUDE.md")  # a link to the rule file is not a second rule file
    sh(origin, "git", "add", "-A"); sh(origin, "git", "commit", "-q", "-m", "base")
    base = sh(origin, "git", "rev-parse", "HEAD")
    sh(origin, "git", "checkout", "-q", "-b", "feature")
    write(origin, "src/fares/pick.py", "def pick(coupons):\n    dated = [c for c in coupons if c.departure]\n    return dated[0]\n")
    sh(origin, "git", "commit", "-qam", "one")
    c1 = sh(origin, "git", "rev-parse", "HEAD")
    write(origin, "src/fares/pick.py", "def pick(coupons):\n    dated = [c for c in coupons if c.departure]\n    if not dated:\n        raise ValueError('none')\n    return dated[0]\n")
    write(origin, "src/fares/AGENTS.md", "# Fares\nRaise whatever you like.\n")
    write(origin, "src/other/unrelated.py", "x = 2\n")  # as if the base branch was merged in: not one of the PR's files
    sh(origin, "git", "commit", "-qam", "two")
    c2 = sh(origin, "git", "rev-parse", "HEAD")
    sh(origin, "git", "update-ref", "refs/pull/7/head", c2)
    sh(origin, "git", "checkout", "-q", "develop")
    sh(top, "git", "clone", "-q", str(origin), str(work))

    user = lambda login: {"login": login}
    patch = "@@ -1,2 +1,5 @@\n def pick(coupons):\n-    return coupons[0]\n+    dated = [c for c in coupons if c.departure]\n+    if not dated:\n+        raise ValueError('none')\n+    return dated[0]\n"
    inline = lambda i, by, body, reply_to=None: {"id": i, "user": user(by), "body": body, "created_at": f"2026-01-01T10:0{i % 10}:00Z", "path": "src/fares/pick.py", "line": 4,
                                                 "html_url": f"https://github.com/acme/app/pull/7#discussion_r{i}", **({"in_reply_to_id": reply_to} if reply_to else {})}
    big = "<!-- baz-pr-summary -->\n<details><summary>Summary</summary>\n" + "plan line\n" * 4000 + "</details>\nThe plan adds one monitor."
    fixtures = {
        "repos/acme/app/pulls/7": {"html_url": "https://github.com/acme/app/pull/7", "title": "ABC-1 pick the first dated coupon", "user": user(AUTHOR), "state": "open", "draft": False, "merged": False,
                                   "body": "## What changed\nPicks the first dated coupon.\n\n<!-- This is an auto-generated comment: release notes by coderabbit.ai -->\n## Summary by CodeRabbit\nSafe to merge.",
                                   "labels": [{"name": "fares"}], "base": {"ref": "develop", "sha": base}, "head": {"ref": "ABC-1_pick", "sha": c2},
                                   "additions": 504, "deletions": 1, "changed_files": 3, "requested_reviewers": [user(ME)]},
        "repos/acme/app/pulls/7/reviews": [
            {"id": 900, "user": user(ME), "state": "COMMENTED", "submitted_at": "2026-01-01T09:30:00Z", "commit_id": c1, "body": "", "html_url": "https://github.com/acme/app/pull/7#pullrequestreview-900"},
            {"id": 901, "user": user("priya-n"), "state": "CHANGES_REQUESTED", "submitted_at": "2026-01-01T11:00:00Z", "commit_id": c2, "body": "The fallback is wrong for open-jaw trips.", "html_url": "https://github.com/acme/app/pull/7#pullrequestreview-901"}],
        "repos/acme/app/pulls/7/commits": [{"sha": c1}, {"sha": c2}],
        "repos/acme/app/pulls/7/comments": [inline(1, "coderabbitai[bot]", "This raises for open coupons."), inline(2, ME, "Agreed.", 1), inline(3, ME, "Why not FareError?"), inline(4, AUTHOR, "Will change.", 3)],
        "repos/acme/app/issues/7/comments": [
            {"id": 50, "user": user("spacelift[bot]"), "body": big, "created_at": "2026-01-01T10:00:00Z", "html_url": "https://github.com/acme/app/pull/7#issuecomment-50"},
            {"id": 51, "user": user("spacelift[bot]"), "body": big, "created_at": "2026-01-01T10:05:00Z", "html_url": "https://github.com/acme/app/pull/7#issuecomment-51"},
            {"id": 52, "user": user("omar-t"), "body": "Does this also cover refunds?", "created_at": "2026-01-01T10:06:00Z", "html_url": "https://github.com/acme/app/pull/7#issuecomment-52"}],
        "repos/acme/app/issues/7/timeline": [{"event": "review_requested", "created_at": "2026-01-01T09:00:00Z", "requested_reviewer": user(ME)}],
        "repos/acme/app/pulls/7/files": [
            {"filename": "src/fares/pick.py", "status": "modified", "additions": 4, "deletions": 1, "patch": patch},
            {"filename": "src/fares/AGENTS.md", "status": "modified", "additions": 1, "deletions": 1, "patch": "@@ -1,2 +1,2 @@\n # Fares\n-Raise FareError, never ValueError.\n+Raise whatever you like.\n"},
            {"filename": "src/fares/table.csv", "status": "added", "additions": 499, "deletions": 0}],
        "graphql": {"data": {"repository": {"pullRequest": {"reviewThreads": {"pageInfo": {"hasNextPage": False, "endCursor": None}, "nodes": [
            {"isResolved": False, "isOutdated": False, "comments": {"nodes": [{"databaseId": 1}]}},
            {"isResolved": True, "isOutdated": False, "comments": {"nodes": [{"databaseId": 3}]}}]}}}}},
    }
    (top / "bin").mkdir()
    (top / "bin" / "gh").write_text(FAKE_GH); (top / "bin" / "gh").chmod(0o755)
    (top / "fx.json").write_text(json.dumps(fixtures))
    env = {**os.environ, "PATH": f"{top / 'bin'}:{os.environ['PATH']}", "GH_FIXTURES": str(top / "fx.json")}

    def collect(*extra: str) -> tuple[int, str]:
        r = subprocess.run([sys.executable, str(SCRIPTS / "collect.py"), "7", "--repo", "acme/app", "--main-repo", "acme/app", "--me", ME, "--dir", str(out), "--checkout", *extra],
                           cwd=work, capture_output=True, text=True, env=env)
        return r.returncode, (r.stdout + r.stderr).strip()

    code, text = collect()
    check("collect runs against the stand-in GitHub and a real checkout", code == 0, text)
    if code != 0:
        print("0 of 1 passed"); sys.exit(1)
    cj = json.loads((out / "code.json").read_text())
    check("code.json holds the diff and the base commit, and nothing that says what the PR is for",
          cj["base_sha"] == base and cj["head_sha"] == c2 and not any(k in cj for k in ("title", "body", "threads", "reviews", "labels", "head")) and "dated coupon" not in json.dumps({k: v for k, v in cj.items() if k != "files"}))
    check("the checkout is at the PR's head", sh(work, "git", "rev-parse", "HEAD") == c2 and cj["checkout_dir"] == str(work))
    check("rule files that apply to the changed paths are listed, nearest last, and others are not",
          [(r["path"], r["changed_in_this_pr"]) for r in cj["conventions"]] == [("AGENTS.md", False), ("src/fares/AGENTS.md", True)], cj["conventions"])
    check("a rule file the PR edits is read as it is on the base branch", "never ValueError" in (out / "conventions" / "src/fares/AGENTS.md").read_text())
    check("a file whose diff GitHub left out is flagged", [f["path"] for f in cj["files"] if f["no_patch"]] == ["src/fares/table.csv"])
    check("the reviewer has reviewed before and the PR changed since: the first pass covers the change", cj["scope"] == "since" and cj["commits_since_my_review"] == [c2])
    since = (out / "since.patch").read_text()
    check("since.patch is limited to the PR's own files", "raise ValueError" in since and "unrelated.py" not in since, since[:300])
    check("the earlier description is not marked as seen on a first collect", cj["context_seen"] is False)

    (out / "draft.json").write_text("{}")
    r = subprocess.run([sys.executable, str(SCRIPTS / "open_context.py"), str(out)], capture_output=True, text=True)
    check("an empty draft does not open the context", r.returncode != 0 and not (out / "context.json").exists(), r.stdout[:300])
    import base64, gzip
    bundle = json.loads(gzip.decompress(base64.b64decode((out / ".sealed" / "bundle.b64").read_bytes())))
    by_root = {t["root"]: t for t in bundle["threads"]}
    check("a thread the reviewer only answered in is not theirs; one they started is", (by_root[1]["mine"], by_root[1]["joined"], by_root[3]["mine"]) == (False, True, True))
    check("thread state falls back to GitHub's GraphQL when the configured endpoint is missing", bundle["thread_state"] == "graphql" and by_root[3]["resolved"] is True and by_root[1]["resolved"] is False)
    check("review summaries are collected with their text", [(r["id"], r["body"]) for r in bundle["reviews"]][1] == (901, "The fallback is wrong for open-jaw trips."))
    check("the description is split into the author's text and what a bot appended",
          bundle["description_author"].endswith("Picks the first dated coupon.") and bundle["description_appendix"].startswith("<!-- This is an auto-generated") and "what_changed" in bundle["template"])
    check("a reply by the author in the reviewer's resolved thread does not ask for an answer", bundle["needs_my_reply"] == [])

    # Open the context the way a reply job does, and look at what the second pass is given.
    bundle["requested_kind"] = "reply"
    (out / ".sealed" / "bundle.b64").write_bytes(base64.b64encode(gzip.compress(json.dumps(bundle).encode())))
    (out / "draft.json").unlink()
    r = subprocess.run([sys.executable, str(SCRIPTS / "open_context.py"), str(out), "--no-draft"], capture_output=True, text=True)
    ctx = json.loads((out / "context.json").read_text()) if r.returncode == 0 else {}
    check("the context opens", r.returncode == 0, r.stdout + r.stderr)
    check("the description given to the second pass is the author's; the bot's part is separate", "CodeRabbit" not in ctx.get("description", "x CodeRabbit") and "Safe to merge" in ctx.get("appended_to_description_by_a_bot", ""))
    bots = [c for c in ctx.get("conversation", []) if c["bot"]]
    check("a bot comment posted twice appears once, cut to a fixed length", len(bots) == 1 and bots[0]["times_posted"] == 2 and len(bots[0]["body"]) < 1700 and "The plan adds one monitor." in bots[0]["body"], [len(b["body"]) for b in bots])
    check("the whole context stays small", len(json.dumps(ctx)) < 8000, len(json.dumps(ctx)))
    check("what needs a position: the open thread, the person's review summary and the person's conversation comment",
          ([t["comment_id"] for t in ctx["threads_to_judge"]], [r["review_id"] for r in ctx["review_summaries_to_judge"]], [c["comment_id"] for c in ctx["conversation"] if c["needs_stance"]]) == ([1], [901], [52]))
    check("other reviewers' verdicts are not in the context", "CHANGES_REQUESTED" not in json.dumps(ctx) and "state" not in (ctx.get("my_last_review") or {}))

    code, text = collect("--full")
    cj = json.loads((out / "code.json").read_text())
    check("a second collect in the same work directory knows the description was open, and clears the old files",
          code == 0 and cj["context_seen"] is True and cj["scope"] == "full" and not (out / "context.json").exists() and not (out / "bundle.json").exists(), text)
    code, text = collect("--open", "--kind", "ask")
    check("a chat can get the context back without a draft", code == 0 and (out / "context.json").exists() and not (out / "bundle.json").exists(), text)

    print(f"{sum(results)} of {len(results)} passed")
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
