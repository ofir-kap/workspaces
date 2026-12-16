#!/usr/bin/env python3
"""Checks the reviewer skill's scripts on a made-up PR: the two-pass order, and each rule finalize enforces.

Run:  python3 review-desk/tests/skill_test.py
No network, no GitHub, no AI. Prints PASS/FAIL per case and exits 1 when any case fails.
"""
import base64
import copy
import gzip
import json
import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent / "skill" / "review-desk" / "scripts"
PATCH = "@@ -1,3 +1,6 @@\n def pick(coupons):\n-    return coupons[0]\n+    dated = [c for c in coupons if c.departure]\n+    if not dated:\n+        raise ValueError('no dated coupon')\n+    return dated[0]\n"
FILE = "src/fares/pick.py"
HEAD = "a" * 40


def thread(root: int, by: str, mine: bool, resolved: bool | None) -> dict:
    return {"root": root, "path": FILE, "line": 3, "url": f"https://github.com/acme/app/pull/7#discussion_r{root}", "mine": mine,
            "started_by": by, "bot": by.endswith("[bot]"), "last_by": by, "last_at": "2026-01-01T10:00:00Z", "resolved": resolved,
            "outdated": False, "comments": [{"id": root, "by": by, "at": "2026-01-01T10:00:00Z", "url": "https://github.com/acme/app/pull/7#r",
                                             "body": "An open coupon has no departure, so this now raises."}]}


BUNDLE = {
    "repo": "acme/app", "doc_id": "7", "me": "sam-r", "pr": 7, "url": "https://github.com/acme/app/pull/7",
    "title": "fix: pick the first dated coupon", "body": "## What changed\nPicks the first coupon that has a date.\n\n## Reversibility\nclass: safe\n",
    "template": {"what_changed": "Picks the first coupon that has a date.", "reversibility_class": "safe"}, "labels": [], "author": "dana-k",
    "state": "open", "draft": False, "merged": False, "base": "develop", "head": "ABC-1_pick", "head_sha": HEAD, "stacked_on": None,
    "jira": ["ABC-1"], "size": {"additions": 4, "deletions": 1, "files": 1}, "requested_reviewers": ["sam-r"],
    "requested_from_me_at": "2026-01-01T09:00:00Z", "my_last_review": None, "commits_since_my_review": [], "since_patch": None,
    "kind": "review", "scope": "full", "requested_kind": "review", "checkout": "ok",
    "files": [{"path": FILE, "status": "modified", "additions": 4, "deletions": 1, "group": "core", "patch": PATCH, "commentable": [1, 2, 3, 4, 5, 6]}],
    "reviews": [], "conversation": [], "needs_my_reply": [],
    "threads": [thread(101, "coderabbitai[bot]", False, False), thread(102, "baz-reviewer[bot]", False, True), thread(103, "jweber", False, None)],
}
DRAFT = {
    "pr": 7, "head_sha": HEAD, "reading": ["pick() now returns the first coupon that has a departure date instead of the first coupon."],
    "changes": [{"what": "A list with no dated coupon now raises ValueError where it used to return the first coupon.", "path": FILE}],
    "traced": ["Callers of pick() in src/fares/journey.py: both pass the ticket's full coupon list and do not catch ValueError."],
    "findings": [
        {"id": "d1", "severity": "should-fix", "path": FILE, "line": 4, "comment": "This raises for a ticket whose coupons are all open.",
         "evidence": "src/fares/journey.py:40 calls pick() without a try; open coupons have departure None (models.py:12)."},
        {"id": "d2", "severity": "nit", "path": FILE, "line": 2, "comment": "The name `dated` hides that order is kept.",
         "evidence": "src/fares/pick.py:2 builds the list in input order."}],
}
REVIEW = {
    "pr": 7, "head_sha": HEAD,
    "brief": {"what": ["Picks the first coupon that has a departure date."], "before": "The first coupon was used even when it had no date.",
              "after": "The first dated coupon is used, and a ticket with none fails.",
              "scenario": {"case": "A ticket whose first coupon is open.", "before": "The open coupon was picked.", "after": "The next dated coupon is picked."},
              "flow": [], "flow_changed": [], "risk": {"reversibility": "Nothing is stored, so a revert is clean.", "recovery": "", "could_break": []}},
    "recommendation": {"reason": "f1: an all-open ticket now raises and no caller handles it."},
    "map": [], "checked": ["Both callers of pick() pass the full coupon list."],
    "findings": [
        {"id": "f1", "severity": "should-fix", "path": FILE, "line": 4, "comment": "This raises for a ticket whose coupons are all open.",
         "evidence": "src/fares/journey.py:40 calls pick() without a try.", "duplicate_of": {"comment_id": 101}},
        {"id": "f2", "severity": "should-fix", "path": None, "line": None, "comment": "The description says a revert is safe and that nothing else changes, but callers now get an exception.",
         "evidence": "src/fares/pick.py:4 raises ValueError; the description's 'What changed' does not mention it.", "duplicate_of": None}],
    "draft_resolution": [
        {"draft": "d1", "outcome": "kept", "finding": "f1"},
        {"draft": "d2", "outcome": "dropped", "why": "The list comprehension keeps input order, which the name does not need to say.", "confirmed_in": "src/fares/pick.py:2"}],
    "description_summary": "It describes the happy path and leaves out that an all-open ticket now raises.",
    "description_check": [{"kind": "wrong", "claim": "A revert is safe and nothing else changes.", "actual": "pick() now raises ValueError for a ticket with no dated coupon.",
                           "where": "src/fares/pick.py:4", "certainty": "certain", "finding": "f2"}],
    "comments_check": [{"comment_id": 101, "stance": "agree", "note": "pick.py:4 raises and journey.py:40 does not catch it.", "finding": "f1"},
                       {"comment_id": 103, "stance": "disagree", "note": "The order is kept by the comprehension at pick.py:2."}],
    "since_last": None, "reply_drafts": [],
}

results: list[bool] = []


def run(script: str, d: Path, *args: str) -> tuple[int, str]:
    r = subprocess.run([sys.executable, str(SCRIPTS / script), str(d), *args], capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip()


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else "  " + detail[:400]))


def workdir(bundle: dict) -> Path:
    d = Path(tempfile.mkdtemp(prefix="rd-skill-"))
    (d / ".sealed").mkdir()
    (d / ".sealed" / "bundle.b64").write_bytes(base64.b64encode(gzip.compress(json.dumps(bundle).encode())))
    code = {k: bundle[k] for k in ("repo", "doc_id", "pr", "base", "head_sha", "size", "kind", "scope", "requested_kind", "checkout",
                                   "commits_since_my_review", "since_patch", "files")}
    (d / "code.json").write_text(json.dumps(code))
    (d / "run.json").write_text(json.dumps({"pr": 7, "kind": "review", "status": "running", "head_sha": HEAD, "session": "session_0EXAMPLEexample01"}))
    return d


def finalize_with(change, expect: str | None, name: str) -> None:
    """Runs the whole flow with one change applied to the review; expect is a piece of the error, or None for success."""
    d = workdir(BUNDLE)
    (d / "draft.json").write_text(json.dumps(DRAFT))
    run("open_context.py", d)
    review = copy.deepcopy(REVIEW)
    change(review)
    (d / "review.json").write_text(json.dumps(review))
    code, out = run("finalize.py", d)
    check(name, (code == 0) if expect is None else (code != 0 and expect in out), out)


def main() -> None:
    # --- the order of the two passes
    d = workdir(BUNDLE)
    check("code.json carries no title, description or comments", not any(k in json.loads((d / "code.json").read_text()) for k in ("title", "body", "threads", "head", "labels")))
    code, out = run("open_context.py", d)
    check("the context stays sealed without a draft", code != 0 and "draft.json is missing" in out and not (d / "bundle.json").exists(), out)
    code, out = run("guard.py", d)
    check("guard works before the context is open", code == 0 and '"go": true' in out, out)
    nofile = copy.deepcopy(DRAFT); nofile["traced"] = ["Looked at the callers and they seem fine."]
    (d / "draft.json").write_text(json.dumps(nofile))
    code, out = run("open_context.py", d)
    check("a traced entry that names no file is refused", code != 0 and "names no file" in out and not (d / "context.json").exists(), out)
    bad = copy.deepcopy(DRAFT); bad["traced"] = []; bad["findings"][0].pop("evidence")
    (d / "draft.json").write_text(json.dumps(bad))
    code, out = run("open_context.py", d)
    check("an incomplete draft is refused and nothing is opened", code != 0 and "traced" in out and "evidence" in out and not (d / "context.json").exists(), out)
    (d / "draft.json").write_text(json.dumps(DRAFT))
    code, out = run("open_context.py", d)
    ctx = json.loads((d / "context.json").read_text()) if (d / "context.json").exists() else {}
    check("a complete draft is sealed and the context opens", code == 0 and (d / "draft_sealed.json").exists() and (d / "bundle.json").exists()
          and [t["comment_id"] for t in ctx.get("open_threads", [])] == [101, 103] and len(ctx.get("resolved_threads", [])) == 1, out)
    quiet = copy.deepcopy(DRAFT); quiet["changes"] = []
    dq = workdir(BUNDLE); (dq / "draft.json").write_text(json.dumps(quiet))
    code, out = run("open_context.py", dq)
    check("a draft that found no behaviour change is accepted", code == 0, out)
    changed = copy.deepcopy(DRAFT); changed["findings"] = []
    (d / "draft.json").write_text(json.dumps(changed)); run("open_context.py", d)
    check("the sealed draft cannot be rewritten afterwards", len(json.loads((d / "draft_sealed.json").read_text())["draft"]["findings"]) == 2)
    code, out = run("open_context.py", workdir(BUNDLE), "--no-draft")
    check("--no-draft is refused for a review job", code != 0 and "only for a job of kind reply" in out, out)

    # --- the review as written passes, and the page's document has the new parts
    d = workdir(BUNDLE)
    (d / "draft.json").write_text(json.dumps(DRAFT)); run("open_context.py", d)
    (d / "review.json").write_text(json.dumps(REVIEW))
    code, out = run("finalize.py", d)
    doc = json.loads((d / "out" / "review_doc.json").read_text()) if code == 0 else {}
    check("a complete two-pass review is accepted", code == 0, out)
    check("document: first read, with what became of each draft finding",
          [(r["id"], r["outcome"]) for r in (doc.get("first_read") or {}).get("findings", [])] == [("d1", "kept"), ("d2", "dropped")])
    check("document: description check and summary", (doc.get("description") or {}).get("checks", [{}])[0].get("finding") == "f2" and bool(doc["description"]["summary"]))
    check("document: a stance on each open thread, none needed for the resolved one",
          [(o.get("stance"), o.get("resolved")) for o in doc.get("others", [])] == [("agree", False), (None, True), ("disagree", None)])
    check("document: where each finding came from, and which one is a description difference",
          [(f.get("origin"), bool(f.get("description_mismatch"))) for f in doc.get("findings", [])] == [("code", False), ("second pass", True)])
    check("document: the suggestion is worked out: an open should-fix means ask",
          (doc.get("recommendation") or {}).get("verdict") == "ask", str(doc.get("recommendation")))
    check("document: summary line counts the already-raised finding", doc.get("verdict_line") == "2 things to check (1 already raised)", str(doc.get("verdict_line")))
    check("document: scenario and session carried", (doc.get("brief") or {}).get("scenario", {}).get("case") and doc.get("session"))

    # --- each rule, one at a time
    def no_seal() -> None:
        d2 = workdir(BUNDLE)
        (d2 / "bundle.json").write_text(json.dumps(BUNDLE)); (d2 / "review.json").write_text(json.dumps(REVIEW))
        c, o = run("finalize.py", d2)
        check("a review without a sealed draft is refused", c != 0 and "draft_sealed.json is missing" in o, o)
    no_seal()
    finalize_with(lambda r: r["recommendation"].update(verdict="approve"), "the findings give ask, not approve", "a written verdict that does not follow from the findings is refused")
    finalize_with(lambda r: r["recommendation"].update(verdict="ask"), None, "a written verdict that matches is accepted")

    def verdict_when(change, want: str, name: str) -> None:
        d3 = workdir(BUNDLE)
        (d3 / "draft.json").write_text(json.dumps(DRAFT)); run("open_context.py", d3)
        review = copy.deepcopy(REVIEW); change(review)
        (d3 / "review.json").write_text(json.dumps(review))
        c, o = run("finalize.py", d3)
        got = json.loads((d3 / "out" / "review_doc.json").read_text())["recommendation"]["verdict"] if c == 0 else o
        check(name, got == want, str(got))
    verdict_when(lambda r: r["findings"][0].update(severity="question"), "ask", "a should-fix and a question give ask")

    def only_nits(r: dict) -> None:
        for f in r["findings"]:
            f["severity"] = "nit"
    verdict_when(only_nits, "approve", "only nits give approve")
    verdict_when(lambda r: r["findings"][1].update(severity="blocker"), "request_changes", "a blocker gives request changes")
    finalize_with(lambda r: r["draft_resolution"].pop(1), "draft finding d2 is not accounted for", "every draft finding must be accounted for")
    finalize_with(lambda r: r["draft_resolution"][1].pop("confirmed_in"), "The description saying so is not enough", "dropping a draft finding needs the code that shows it was wrong")
    finalize_with(lambda r: r["description_check"][0].update(finding=None), "you are certain the description and the code differ", "a certain description mismatch must be a finding")
    finalize_with(lambda r: r["description_check"][0].update(certainty="likely", finding=None), None, "an uncertain mismatch may stay unraised")
    finalize_with(lambda r: r["description_check"].append({"kind": "missing", "claim": "No mention of the new exception.", "actual": "pick() raises.", "where": "pick.py:4", "certainty": "certain", "finding": None}), None, "a harmless omission is listed without being raised")
    finalize_with(lambda r: r["description_check"].append({"kind": "unverified", "claim": "The flag is on for one customer.", "actual": "Flag state is not in the repository.", "certainty": "unsure", "finding": None}), None, "a claim the code cannot settle is listed as unverified")
    finalize_with(lambda r: r.pop("description_summary"), "description_summary", "the description must be summed up when there is one")
    finalize_with(lambda r: r["comments_check"].pop(1), "no stance on the open thread by jweber", "every open thread needs a stance")
    finalize_with(lambda r: r["findings"][0].update(duplicate_of=None), "you agree and the thread is still open", "agreeing with an open comment means it is a finding")
    finalize_with(lambda r: r["comments_check"].append({"comment_id": 102, "stance": "fixed", "note": "Resolved thread."}), "is not the first comment of an open thread", "a resolved thread takes no stance")
    finalize_with(lambda r: r["findings"][0].pop("evidence"), "evidence must say what you read", "a finding needs evidence")
    finalize_with(lambda r: r["brief"]["risk"].update(reversibility="x" * 401), "must be 2-400 characters", "an over-long reversibility text is named as too long")
    finalize_with(lambda r: r["findings"].extend({"id": f"x{i}", "severity": "nit", "path": None, "line": None, "comment": "Nit: x.", "evidence": "pick.py:2 shows it.", "duplicate_of": None} for i in range(20)), None, "twenty-two findings are allowed")

    # --- a chat that changes the review: the suggestion is worked out again
    d = workdir(BUNDLE)
    (d / "draft.json").write_text(json.dumps(DRAFT)); run("open_context.py", d)
    (d / "review.json").write_text(json.dumps(REVIEW)); run("finalize.py", d)
    (d / "prev" / "reviews").mkdir(parents=True)
    (d / "prev" / "reviews" / "7.json").write_text((d / "out" / "review_doc.json").read_text())
    (d / "answer.json").write_text(json.dumps({"changes": [{"action": "withdraw", "finding": "f1"}]}))
    code, out = run("answer.py", d)
    after = json.loads((d / "out" / "review_doc.json").read_text()) if code == 0 else {}
    check("chat: withdrawing one of two should-fix findings keeps the suggestion and its reason", code == 0 and after["recommendation"]["verdict"] == "ask" and after["findings"][0]["status"] == "withdrawn", out)
    (d / "answer.json").write_text(json.dumps({"changes": [{"action": "withdraw", "finding": "f1"}, {"action": "withdraw", "finding": "f2"}]}))
    code, out = run("answer.py", d)
    check("chat: withdrawing every open finding asks for a new reason", code != 0 and "changes from ask to approve" in out, out)
    (d / "answer.json").write_text(json.dumps({"changes": [{"action": "add", "finding": {"id": "f9", "severity": "blocker", "path": FILE, "line": 6,
                                                "comment": "Returns the wrong coupon.", "evidence": "src/fares/pick.py:6 returns dated[0] after the filter."}}],
                                              "recommendation": {"reason": "f9 is a blocker."}}))
    code, out = run("answer.py", d)
    after = json.loads((d / "out" / "review_doc.json").read_text()) if code == 0 else {}
    check("chat: an added blocker turns the suggestion to request changes", code == 0 and after["recommendation"]["verdict"] == "request_changes" and after["findings"][-1]["origin"] == "chat", out)

    print(f"{sum(results)} of {len(results)} passed")
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
