#!/usr/bin/env python3
"""Checks the reviewer skill's scripts on a made-up PR: the two-pass order, and each rule the scripts enforce.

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
# The checkout the references are checked against: path -> number of lines.
TREE = {FILE: 6, "src/fares/journey.py": 60, "src/fares/models.py": 20, "src/fares/legacy.py": 90}


def thread(root: int, by: str, mine: bool, resolved: bool | None, outdated: bool | None = False) -> dict:
    return {"root": root, "path": FILE, "line": 3, "url": f"https://github.com/acme/app/pull/7#discussion_r{root}", "mine": mine, "joined": mine,
            "started_by": by, "bot": by.endswith("[bot]"), "last_by": by, "last_at": "2026-01-01T10:00:00Z", "resolved": resolved,
            "outdated": outdated, "comments": [{"id": root, "by": by, "at": "2026-01-01T10:00:00Z", "url": "https://github.com/acme/app/pull/7#r",
                                                "body": "An open coupon has no departure, so this now raises."}]}


BUNDLE = {
    "repo": "acme/app", "doc_id": "7", "me": "sam-r", "pr": 7, "url": "https://github.com/acme/app/pull/7",
    "title": "fix: pick the first dated coupon", "body": "## What changed\nPicks the first coupon that has a date. The name `dated` is deliberately short.\n\n## Reversibility\nclass: safe\n",
    "description_author": "## What changed\nPicks the first coupon that has a date. The name `dated` is deliberately short.\n\n## Reversibility\nclass: safe",
    "description_appendix": "", "template": {"what_changed": "Picks the first coupon that has a date."}, "labels": [], "author": "dana-k",
    "state": "open", "draft": False, "merged": False, "base": "develop", "base_sha": "b" * 40, "head": "ABC-1_pick", "head_sha": HEAD, "stacked_on": None,
    "jira": ["ABC-1"], "size": {"additions": 4, "deletions": 1, "files": 1}, "requested_reviewers": ["sam-r"],
    "requested_from_me_at": "2026-01-01T09:00:00Z", "my_last_review": None, "commits_since_my_review": [], "since_patch": None,
    "kind": "review", "scope": "full", "requested_kind": "review", "checkout": "ok", "checkout_dir": None, "conventions": [], "context_seen": False,
    "thread_state": "endpoint",
    "files": [{"path": FILE, "status": "modified", "additions": 4, "deletions": 1, "group": "core", "patch": PATCH, "no_patch": False, "commentable": [1, 2, 3, 4, 5, 6]}],
    "reviews": [{"id": 900, "by": "coderabbitai[bot]", "bot": True, "bot_written": False, "state": "APPROVED", "at": "2026-01-01T10:00:00Z", "commit": HEAD, "url": "https://github.com/acme/app/pull/7#pullrequestreview-900", "body": "Actionable comments posted: 1"}],
    "conversation": [], "needs_my_reply": [],
    "threads": [thread(101, "coderabbitai[bot]", False, False), thread(102, "baz-reviewer[bot]", False, True, True), thread(103, "jweber", False, None)],
}
DRAFT = {
    "pr": 7, "head_sha": HEAD, "first_pass_by": "subagent",
    "reading": ["pick() now returns the first coupon that has a departure date instead of the first coupon."],
    "files": [{"path": FILE, "read": "full"}],
    "changes": [{"what": "A list with no dated coupon now raises ValueError where it used to return the first coupon.", "path": FILE}],
    "traced": ["Callers of pick() in src/fares/journey.py: both pass the ticket's full coupon list and do not catch ValueError."],
    "answers": {"callers": "Two callers in src/fares/journey.py; neither catches the new ValueError.",
                "new_reads_old": "Nothing is stored, so there is no old data to read.",
                "old_reads_new": "Nothing is written, so the old code has nothing new to read.",
                "failure_paths": "ValueError reaches the journey builder and its caller unhandled.",
                "outside_gate": "Everything: there is no flag, so it takes effect on merge."},
    "risk": {"reversibility": "Nothing is stored, so a revert is clean.", "recovery": "", "could_break": ["The journey builder, which calls pick() for every ticket."]},
    "known_risks": [{"risk": "A ticket with no coupons at all raises IndexError, as it did before.", "here": "src/fares/pick.py:6", "precedent": "src/fares/legacy.py:40"}],
    "findings": [
        {"id": "d1", "severity": "should-fix", "path": FILE, "line": 4, "comment": "This raises for a ticket whose coupons are all open.",
         "evidence": "src/fares/journey.py:40 calls pick() without a try; open coupons have departure None (src/fares/models.py:12)."},
        {"id": "d2", "severity": "nit", "path": FILE, "line": 2, "comment": "The name `dated` hides that order is kept.",
         "evidence": "src/fares/pick.py:2 builds the list in input order."}],
}
REVIEW = {
    "pr": 7, "head_sha": HEAD,
    "brief": {"what": ["Picks the first coupon that has a departure date."], "before": "The first coupon was used even when it had no date.",
              "after": "The first dated coupon is used, and a ticket with none fails.",
              "scenario": {"case": "A ticket whose first coupon is open.", "before": "The open coupon was picked.", "after": "The next dated coupon is picked."},
              "flow": [], "flow_changed": []},
    "recommendation": {"reason": "d1: an all-open ticket now raises and no caller handles it."},
    "map": [], "checked": ["Both callers of pick() pass the full coupon list."],
    "findings": [
        {"id": "f2", "severity": "should-fix", "path": None, "line": None, "comment": "The description says a revert is safe and that nothing else changes, but callers now get an exception.",
         "evidence": "src/fares/pick.py:4 raises ValueError; the description's 'What changed' does not mention it.", "duplicate_of": None}],
    "draft_resolution": [
        {"draft": "d1", "outcome": "kept", "duplicate_of": {"comment_id": 101}},
        {"draft": "d2", "outcome": "dropped", "why": "The list comprehension keeps input order, which the name does not need to say.", "confirmed_in": "src/fares/pick.py:2"}],
    "description_summary": "It describes the happy path and leaves out that an all-open ticket now raises.",
    "description_check": [{"kind": "wrong", "claim": "A revert is safe and nothing else changes.", "actual": "pick() now raises ValueError for a ticket with no dated coupon.",
                           "where": "src/fares/pick.py:4", "certainty": "certain", "finding": "f2"}],
    "comments_check": [{"comment_id": 101, "stance": "agree", "note": "pick.py:4 raises and journey.py:40 does not catch it.", "finding": "d1"},
                       {"comment_id": 103, "stance": "disagree", "note": "The order is kept by the comprehension, so the first dated coupon is the earliest.", "confirmed_in": "src/fares/pick.py:2"}],
    "since_last": None, "reply_drafts": [],
}

results: list[bool] = []


def run(script: str, d: Path, *args: str) -> tuple[int, str]:
    r = subprocess.run([sys.executable, str(SCRIPTS / script), str(d), *args], capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip()


def check(name: str, ok: object, detail: object = "") -> None:
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else "  " + str(detail)[:500]))


def workdir(bundle: dict) -> Path:
    d = Path(tempfile.mkdtemp(prefix="rd-skill-"))
    for path, n in TREE.items():
        (d / "repo" / path).parent.mkdir(parents=True, exist_ok=True)
        (d / "repo" / path).write_text("".join(f"line {i}\n" for i in range(1, n + 1)))
    bundle = {**bundle, "checkout_dir": str(d / "repo")}
    (d / ".sealed").mkdir()
    (d / ".sealed" / "bundle.b64").write_bytes(base64.b64encode(gzip.compress(json.dumps(bundle).encode())))
    code = {k: bundle[k] for k in ("repo", "doc_id", "pr", "state", "merged", "base", "base_sha", "head_sha", "size", "kind", "scope", "requested_kind",
                                   "checkout", "checkout_dir", "commits_since_my_review", "since_patch", "conventions", "context_seen", "files")}
    (d / "code.json").write_text(json.dumps(code))
    (d / "run.json").write_text(json.dumps({"pr": 7, "kind": "review", "status": "running", "head_sha": HEAD, "session": "session_0EXAMPLEexample01"}))
    return d


def flow(bundle: dict = BUNDLE, draft_change=None, review_change=None) -> tuple[int, str, dict, Path]:
    """The whole flow with optional changes; returns finalize's exit code, its output, and the document."""
    d = workdir(bundle)
    draft = copy.deepcopy(DRAFT)
    if draft_change:
        draft_change(draft)
    (d / "draft.json").write_text(json.dumps(draft))
    code, out = run("open_context.py", d)
    if code != 0:
        return code, "open_context: " + out, {}, d
    review = copy.deepcopy(REVIEW)
    if review_change:
        review_change(review)
    (d / "review.json").write_text(json.dumps(review))
    code, out = run("finalize.py", d)
    return code, out, (json.loads((d / "out" / "review_doc.json").read_text()) if code == 0 else {}), d


def refused(name: str, expect: str, bundle: dict = BUNDLE, draft_change=None, review_change=None) -> None:
    code, out, _, _ = flow(bundle, draft_change, review_change)
    check(name, code != 0 and expect in out, out)


def accepted(name: str, bundle: dict = BUNDLE, draft_change=None, review_change=None, want=None) -> dict:
    code, out, doc, _ = flow(bundle, draft_change, review_change)
    check(name, code == 0 and (want is None or want(doc)), out if code else json.dumps({k: doc.get(k) for k in ("verdict_line", "recommendation")}))
    return doc


def draft_refused(name: str, expect: str, change) -> None:
    d = workdir(BUNDLE)
    draft = copy.deepcopy(DRAFT)
    change(draft)
    (d / "draft.json").write_text(json.dumps(draft))
    code, out = run("open_context.py", d)
    check(name, code != 0 and expect in out and not (d / "context.json").exists(), out)


def only_nits(r: dict) -> None:
    r["findings"] = []
    r["draft_resolution"][0] = {"draft": "d1", "outcome": "dropped", "why": "The caller wraps the call in a try and returns an empty journey.", "confirmed_in": "src/fares/journey.py:38"}
    r["draft_resolution"][1] = {"draft": "d2", "outcome": "kept"}
    r["description_check"] = []
    r["comments_check"][0] = {"comment_id": 101, "stance": "fixed", "note": "The caller catches ValueError and returns an empty journey.", "confirmed_in": "src/fares/journey.py:38"}
    r["recommendation"] = {"reason": "Only a naming nit is open."}


def main() -> None:
    # --- the order of the two passes
    d = workdir(BUNDLE)
    check("code.json carries no title, description or comments", not any(k in json.loads((d / "code.json").read_text()) for k in ("title", "body", "threads", "head", "labels", "reviews")))
    code, out = run("open_context.py", d)
    check("the context stays sealed without a draft", code != 0 and "draft.json is missing" in out and not (d / "context.json").exists(), out)
    (d / "prev" / "reviews").mkdir(parents=True)
    (d / "prev" / "reviews" / "7.json").write_text(json.dumps({"pr": 7, "head_sha": "0" * 40, "status": "ready"}))
    code, out = run("guard.py", d)
    check("guard works before the context is open, and puts the earlier review out of reach",
          code == 0 and '"go": true' in out and not (d / "prev" / "reviews").exists() and (d / ".sealed" / "prev" / "reviews" / "7.json").exists(), out)
    (d / "draft.json").write_text(json.dumps(DRAFT))
    code, out = run("open_context.py", d, "--check")
    check("the first pass can check its draft without opening anything", code == 0 and '"ok": true' in out and not (d / "context.json").exists() and not (d / "draft_sealed.json").exists(), out)
    code, out = run("open_context.py", d)
    ctx = json.loads((d / "context.json").read_text()) if (d / "context.json").exists() else {}
    check("a complete draft is sealed and the context opens", code == 0 and (d / "draft_sealed.json").exists() and not (d / "bundle.json").exists()
          and [t["comment_id"] for t in ctx.get("threads_to_judge", [])] == [101, 103] and len(ctx.get("threads_resolved_and_outdated", [])) == 1, out)
    check("the earlier review is back once the draft is sealed", (d / "prev" / "reviews" / "7.json").exists())
    check("the context leaves out what other reviewers concluded", "reviews" not in ctx and "APPROVED" not in json.dumps(ctx))
    changed = copy.deepcopy(DRAFT); changed["findings"] = []
    (d / "draft.json").write_text(json.dumps(changed)); run("open_context.py", d)
    check("the sealed draft cannot be rewritten afterwards", len(json.loads((d / "draft_sealed.json").read_text())["draft"]["findings"]) == 2)
    (d / "draft_sealed.json").unlink()
    code, out = run("open_context.py", d)
    check("no draft can be sealed once the description is open", code != 0 and "already open" in out and not (d / "draft_sealed.json").exists(), out)
    code, out = run("open_context.py", workdir(BUNDLE), "--no-draft")
    check("--no-draft is refused for a review job", code != 0 and "only for a job of kind reply" in out, out)
    dm = workdir({**BUNDLE, "merged": True, "state": "closed"})
    code, out = run("guard.py", dm)
    check("guard stops for a merged PR", '"go": false' in out and "merged" in out, out)
    code, out = run("guard.py", dm, "--force")
    check("guard lets a forced review of a merged PR through", '"go": true' in out, out)

    # --- what the draft has to show
    draft_refused("a traced entry that names no real file is refused", "names no file", lambda x: x.update(traced=["Looked at the callers, e.g. the journey builder, and they seem fine."]))
    draft_refused("evidence without a reference is refused", "it names no path:line", lambda x: x["findings"][0].update(evidence="It is obvious from the code."))
    draft_refused("evidence that names a file that does not exist is refused", "is not a file in the checkout", lambda x: x["findings"][0].update(evidence="src/fares/nothing.py:4 calls it without a try."))
    draft_refused("evidence that names a line past the end of the file is refused", "has 6 lines, not 99", lambda x: x["findings"][0].update(evidence="src/fares/pick.py:99 raises."))
    draft_refused("the five answers are required", "answers.old_reads_new", lambda x: x["answers"].pop("old_reads_new"))
    draft_refused("every changed file needs a row saying how it was read", "have no row", lambda x: x.update(files=[]))
    draft_refused("a code diff with no behaviour change needs a reason", "changes is empty although the diff touches code", lambda x: x.update(changes=[]))
    draft_refused("who wrote the first pass must be stated", "first_pass_by", lambda x: x.pop("first_pass_by"))
    draft_refused("a known risk needs a precedent in existing code", "that line is added by this PR", lambda x: x["known_risks"][0].update(precedent="src/fares/pick.py:4"))
    draft_refused("an incomplete draft is refused and nothing is opened", "reversibility", lambda x: x.pop("risk"))

    # --- the review as written passes, and the page's document has the new parts
    code, out, doc, d = flow()
    check("a complete two-pass review is accepted", code == 0, out)
    check("document: first read, with what became of each draft finding",
          [(r["id"], r["outcome"]) for r in (doc.get("first_read") or {}).get("findings", [])] == [("d1", "kept"), ("d2", "dropped")])
    check("document: a kept finding is the draft's own, under its draft id", [(f["id"], f["severity"], f["origin"]) for f in doc.get("findings", [])] == [("d1", "should-fix", "code"), ("f2", "should-fix", "second pass")], doc.get("findings"))
    check("document: description check and summary", (doc.get("description") or {}).get("checks", [{}])[0].get("finding") == "f2" and bool(doc["description"]["summary"]))
    check("document: a position on each open thread, none needed for the resolved and outdated one",
          [(o.get("stance"), o.get("resolved")) for o in doc.get("others", [])] == [("agree", False), (None, True), ("disagree", None)], doc.get("others"))
    check("document: the suggestion is worked out: an open should-fix means ask", (doc.get("recommendation") or {}).get("verdict") == "ask", doc.get("recommendation"))
    check("document: summary line counts the already-raised finding and the known risk", doc.get("verdict_line") == "2 things to check (1 already raised) · 1 known risk", doc.get("verdict_line"))
    check("document: risk comes from the sealed draft", doc["brief"]["risk"]["reversibility"] == DRAFT["risk"]["reversibility"] and doc["first_read"]["blind"] is True)
    check("document: what was read, and the five answers", doc["first_read"]["files_read"]["full"] == 1 and doc["first_read"]["not_read"] == [] and len(doc["first_read"]["answers"]) == 5)
    check("document: scenario and session carried", (doc.get("brief") or {}).get("scenario", {}).get("case") and doc.get("session"))

    # --- each rule, one at a time
    def no_seal() -> None:
        d2 = workdir(BUNDLE)
        (d2 / "review.json").write_text(json.dumps(REVIEW))
        c, o = run("finalize.py", d2)
        check("a review written before the context was opened is refused", c != 0 and "context.json is missing" in o, o)
        (d2 / "context.json").write_text("{}")
        c, o = run("finalize.py", d2)
        check("a review without a sealed draft is refused", c != 0 and "draft_sealed.json is missing" in o, o)
    no_seal()

    def tampered() -> None:
        d2 = workdir(BUNDLE)
        (d2 / "draft.json").write_text(json.dumps(DRAFT)); run("open_context.py", d2)
        s = json.loads((d2 / "draft_sealed.json").read_text()); s["draft"]["findings"] = []
        (d2 / "draft_sealed.json").write_text(json.dumps(s))
        r = copy.deepcopy(REVIEW); r["draft_resolution"] = []
        (d2 / "review.json").write_text(json.dumps(r))
        c, o = run("finalize.py", d2)
        check("a sealed draft that was edited afterwards is refused", c != 0 and "changed after it was sealed" in o, o)
    tampered()
    refused("a written verdict that does not follow from the findings is refused", "the findings give ask, not no_blocking_findings", review_change=lambda r: r["recommendation"].update(verdict="no_blocking_findings"))
    accepted("a written verdict that matches is accepted", review_change=lambda r: r["recommendation"].update(verdict="ask"))
    accepted("only nits give no blocking findings, and the line never says safe", review_change=only_nits,
             want=lambda x: x["recommendation"]["verdict"] == "no_blocking_findings" and x["verdict_line"] == "No blocking findings · 1 nit · 1 known risk")
    accepted("a blocker gives request changes", review_change=lambda r: r["findings"][0].update(severity="blocker"), want=lambda x: x["recommendation"]["verdict"] == "request_changes" and x["findings"][0]["id"] == "f2")

    def unsure(r: dict) -> None:
        only_nits(r)
        r["comments_check"][1] = {"comment_id": 103, "stance": "unsure", "note": "Depends on whether coupons arrive sorted, which this code does not show."}
    accepted("a comment the review could not settle keeps the suggestion at ask", review_change=unsure,
             want=lambda x: x["recommendation"]["verdict"] == "ask" and x["verdict_line"].startswith("1 comment not settled · 1 nit"))
    refused("every draft finding must be accounted for", "draft finding d2 is not accounted for", review_change=lambda r: r["draft_resolution"].pop(1))
    refused("dropping a draft finding needs the line of code that shows it was wrong", "The description saying so is not enough", review_change=lambda r: r["draft_resolution"][1].update(confirmed_in="see description"))
    refused("a kept finding cannot be written again at another level", "id missing or already used",
            review_change=lambda r: r["findings"].append({"id": "d1", "severity": "nit", "path": FILE, "line": 4, "comment": "Nit: raises.", "evidence": "src/fares/pick.py:4 raises.", "duplicate_of": None}))

    def lowered(with_ref: bool):
        def change(r: dict) -> None:
            r["findings"].append({"id": "f3", "severity": "nit", "path": FILE, "line": 4, "comment": "Raises for an all-open ticket.", "evidence": "src/fares/pick.py:4 raises.", "duplicate_of": {"comment_id": 101}})
            r["draft_resolution"][0] = {"draft": "d1", "outcome": "revised", "finding": "f3", "why": "The caller turns the error into an empty journey, so nothing breaks.",
                                        **({"confirmed_in": "src/fares/journey.py:38"} if with_ref else {})}
            r["comments_check"][0]["finding"] = "f3"
        return change
    refused("lowering a draft finding needs the line of code that shows it", "Lowering a finding needs", review_change=lowered(False))
    accepted("a draft finding can be lowered when the code is shown", review_change=lowered(True), want=lambda x: [f["id"] for f in x["findings"]] == ["f2", "f3"])
    refused("only a nit can be set aside because the author states it", "only a draft nit can be set aside", review_change=lambda r: r["draft_resolution"].__setitem__(0, {"draft": "d1", "outcome": "stated_by_author", "quote": "Picks the first coupon that has a date."}))
    refused("the author's statement has to be in the description", "the author's own words", review_change=lambda r: r["draft_resolution"].__setitem__(1, {"draft": "d2", "outcome": "stated_by_author", "quote": "The short name is on purpose and agreed."}))
    accepted("a nit the author states openly is set aside with their words", review_change=lambda r: r["draft_resolution"].__setitem__(1, {"draft": "d2", "outcome": "stated_by_author", "quote": "The name `dated` is deliberately short."}),
             want=lambda x: x["first_read"]["findings"][1]["outcome"] == "stated_by_author")
    refused("a certain description mismatch must be a finding", "you are certain the description and the code differ", review_change=lambda r: r["description_check"][0].update(finding=None))
    accepted("an uncertain mismatch may stay unraised", review_change=lambda r: r["description_check"][0].update(certainty="likely", finding=None))
    refused("a description difference needs the line that shows it", "'where' must be the path:line", review_change=lambda r: r["description_check"][0].update(where="the picker"))
    accepted("a claim the code cannot settle is counted on the summary line",
             review_change=lambda r: r["description_check"].append({"kind": "unverified", "claim": "The flag is on for one customer.", "actual": "Flag state is not in the repository.", "certainty": "unsure", "finding": None}),
             want=lambda x: x["verdict_line"].endswith("1 claim not verifiable"))
    refused("the description must be summed up when there is one", "description_summary", review_change=lambda r: r.pop("description_summary"))
    refused("every open thread needs a position", "no position on the thread by jweber", review_change=lambda r: r["comments_check"].pop(1))
    refused("agreeing with a comment means it is a finding", "you agree, so the problem is still in the PR", review_change=lambda r: r["draft_resolution"][0].update(duplicate_of=None))
    refused("disagreeing needs the line of code that shows it", "sets someone's point aside", review_change=lambda r: r["comments_check"][1].pop("confirmed_in"))
    refused("a thread on a line of code cannot be waved through as no claim", "no_claim is for a summary", review_change=lambda r: r["comments_check"].__setitem__(1, {"comment_id": 103, "stance": "no_claim", "note": "Nothing about the code."}))
    refused("a resolved and outdated thread takes no position", "is not something that needs a position", review_change=lambda r: r["comments_check"].append({"comment_id": 102, "stance": "fixed", "note": "Resolved thread, the code moved on.", "confirmed_in": "src/fares/pick.py:2"}))
    refused("'right, but not this PR' needs existing code that does the same", "valid_not_this_pr needs 'precedent'", review_change=lambda r: r["comments_check"].__setitem__(1, {"comment_id": 103, "stance": "valid_not_this_pr", "note": "Order is not guaranteed by the caller either."}))
    accepted("'right, but not this PR' goes on the known-risks list", review_change=lambda r: r["comments_check"].__setitem__(1, {"comment_id": 103, "stance": "valid_not_this_pr", "note": "Order is not guaranteed by the caller either.", "precedent": "src/fares/legacy.py:12"}),
             want=lambda x: len(x["known_risks"]) == 2 and x["known_risks"][1]["raised_by"] == "jweber" and "2 known risks" in x["verdict_line"])
    refused("a finding needs evidence that points at code", "evidence must point at the code", review_change=lambda r: r["findings"][0].update(evidence="The description does not mention it at all."))
    refused("the second pass does not write the risk section", "brief.risk is not written in the second pass", review_change=lambda r: r["brief"].update(risk={"reversibility": "safe"}))

    resolved_same = {**BUNDLE, "threads": BUNDLE["threads"] + [thread(104, "priya-n", False, True, False)]}
    refused("a thread resolved with the code under it unchanged needs a position", "no position on the thread by priya-n", bundle=resolved_same)
    people = {**BUNDLE, "reviews": BUNDLE["reviews"] + [{"id": 901, "by": "priya-n", "bot": False, "bot_written": False, "state": "CHANGES_REQUESTED", "at": "2026-01-01T11:00:00Z", "commit": HEAD,
                                                        "url": "https://github.com/acme/app/pull/7#pullrequestreview-901", "body": "The fallback picks the wrong coupon for open-jaw trips."}],
              "conversation": [{"id": 950, "by": "omar-t", "bot": False, "bot_written": False, "at": "2026-01-01T11:00:00Z", "url": "https://github.com/acme/app/pull/7#issuecomment-950", "body": "Thanks for picking this up."},
                               {"id": 951, "by": "dana-k", "bot": False, "bot_written": False, "at": "2026-01-01T11:00:00Z", "url": "https://github.com/acme/app/pull/7#issuecomment-951", "body": "Pushed a fix."}]}
    refused("a person's review summary needs a position", "no position on the review summary by priya-n", bundle=people)

    def with_people(r: dict) -> None:
        r["findings"].append({"id": "f4", "severity": "should-fix", "path": FILE, "line": 6, "comment": "For an open-jaw trip this returns the outbound coupon.",
                              "evidence": "src/fares/pick.py:6 returns the first dated coupon whatever its direction.", "duplicate_of": {"review_id": 901}})
        r["comments_check"] += [{"review_id": 901, "stance": "agree", "note": "pick.py:6 ignores direction.", "finding": "f4"},
                                {"comment_id": 950, "stance": "no_claim", "note": "A thank-you."}]
    accepted("review summaries and conversation comments from people get a position; the author's own do not need one", bundle=people, review_change=with_people,
             want=lambda x: [(o["where"], o.get("stance")) for o in x["others"][-2:]] == [("conversation", "no_claim"), ("review", "agree")] and x["findings"][-1]["duplicate_of"]["by"] == "priya-n")

    def many(n_fresh: int, n_dup: int, overflow: int = 0):
        def change(r: dict) -> None:
            r["findings"] += [{"id": f"x{i}", "severity": "nit", "path": None, "line": None, "comment": "Nit: x.", "evidence": "src/fares/pick.py:2 shows it.", "duplicate_of": None} for i in range(n_fresh)]
            r["findings"] += [{"id": f"y{i}", "severity": "nit", "path": None, "line": None, "comment": "Nit: y.", "evidence": "src/fares/pick.py:2 shows it.", "duplicate_of": {"comment_ids": [101, 103]}} for i in range(n_dup)]
            if overflow:
                r["overflow"] = overflow
        return change
    refused("more than forty findings nobody else raised are refused", "put the number left out in 'overflow'", review_change=many(40, 0))
    accepted("findings someone else already raised do not count towards the cap, and one may name several comments", review_change=many(39, 30, 6),
             want=lambda x: len(x["findings"]) == 71 and x["overflow"] == 6 and "6 more not listed" in x["verdict_line"] and x["findings"][-1]["duplicate_of"]["more"] == 1)
    refused("an overflow count is only for a full list", "above 0 only with", review_change=many(2, 0, 3))
    accepted("a file that was not read is counted on the summary line", draft_change=lambda x: x.update(files=[], files_rest="not read"), want=lambda x: x["verdict_line"].endswith("1 file not read"))
    accepted("a first pass by a session that had seen the description is marked", bundle={**BUNDLE, "context_seen": True}, draft_change=lambda x: x.update(first_pass_by="self"),
             want=lambda x: x["first_read"]["blind"] is False and x["verdict_line"].endswith("first pass not blind"))
    accepted("a first pass by a new agent is blind even then", bundle={**BUNDLE, "context_seen": True}, want=lambda x: x["first_read"]["blind"] is True)

    # --- a re-review: the reviewer's own point that is still open is a finding
    again = {**BUNDLE, "kind": "rereview", "my_last_review": {"state": "COMMENTED", "at": "2026-01-01T08:00:00Z", "commit": "c" * 40},
             "threads": BUNDLE["threads"] + [thread(105, "sam-r", True, False)]}
    since = lambda finding: lambda r: r.update(since_last={"summary": ["The filter was added."], "my_comments": [{"comment_id": 105, "state": "not_addressed", "note": "Still raises.", **({"finding": finding} if finding else {})}]})
    refused("the reviewer's own open point must be a finding", "the reviewer's point is still open", bundle=again, review_change=since(None))

    def own_point(r: dict) -> None:
        since("d1")(r)
        r["draft_resolution"][0]["duplicate_of"] = {"comment_ids": [101, 105]}
    accepted("the reviewer's own open point, as a finding", bundle=again, review_change=own_point, want=lambda x: x["verdict_line"].startswith("0 of 1 of your comments addressed"))

    # --- a chat that changes the review: the suggestion is worked out again
    code, out, doc, d = flow()
    (d / "prev" / "reviews").mkdir(parents=True, exist_ok=True)
    (d / "prev" / "reviews" / "7.json").write_text((d / "out" / "review_doc.json").read_text())

    def chat(answer: dict) -> tuple[int, str, dict]:
        (d / "answer.json").write_text(json.dumps(answer))
        c, o = run("answer.py", d)
        return c, o, (json.loads((d / "out" / "review_doc.json").read_text()) if c == 0 else {})
    wd = {"why": "The caller catches the error and returns an empty journey.", "confirmed_in": "src/fares/journey.py:38"}
    code, out, after = chat({"changes": [{"action": "withdraw", "finding": "d1"}]})
    check("chat: withdrawing a finding needs the line of code that shows why", code != 0 and "withdrawing a finding needs" in out, out)
    code, out, after = chat({"changes": [{"action": "withdraw", "finding": "d1", **wd}]})
    check("chat: withdrawing one of two should-fix findings keeps the suggestion and its reason", code == 0 and after["recommendation"]["verdict"] == "ask" and after["findings"][0]["status"] == "withdrawn" and after["findings"][0]["withdrawn_why"], out)
    code, out, after = chat({"changes": [{"action": "withdraw", "finding": "d1", **wd}, {"action": "withdraw", "finding": "f2", **wd}]})
    check("chat: withdrawing every open finding asks for a new reason", code != 0 and "changes from ask to no_blocking_findings" in out, out)
    code, out, after = chat({"changes": [{"action": "reword", "finding": "d1", "comment": "Raises for an all-open ticket.", "severity": "nit"}]})
    check("chat: changing a finding's level needs the line of code that shows why", code != 0 and "changing should-fix to nit needs" in out, out)
    code, out, after = chat({"changes": [{"action": "reword", "finding": "d1", "comment": "Raises for an all-open ticket.", "severity": "nit", **wd}]})
    check("chat: a lowered finding gets the nit prefix", code == 0 and after["findings"][0]["comment"].startswith("Nit: ") and after["findings"][0]["severity_was"] == "should-fix", out)
    (d / "prev" / "reviews" / "7.json").write_text(json.dumps(after))
    code, out, after = chat({"changes": [{"action": "reword", "finding": "d1", "comment": "Nit: raises for an all-open ticket.", "severity": "should-fix", **wd}]})
    check("chat: a raised finding loses the nit prefix", code == 0 and after["findings"][0]["comment"] == "Raises for an all-open ticket.", after and after["findings"][0]["comment"])
    code, out, after = chat({"changes": [{"action": "add", "finding": {"id": "f9", "severity": "blocker", "path": FILE, "line": 6, "comment": "Returns the wrong coupon.",
                                                                       "evidence": "src/fares/pick.py:6 returns dated[0] after the filter.", "duplicate_of": {"comment_id": 103}}}],
                             "recommendation": {"reason": "f9 is a blocker."}})
    check("chat: an added blocker turns the suggestion to request changes, and may name the comment it repeats",
          code == 0 and after["recommendation"]["verdict"] == "request_changes" and after["findings"][-1]["origin"] == "chat" and after["findings"][-1]["duplicate_of"]["by"] == "jweber", out)

    # --- a reply job on a commit that already has a review keeps that review
    asked = {**BUNDLE, "requested_kind": "reply", "needs_my_reply": [{"comment_id": 103, "where": "thread", "path": FILE, "line": 3, "url": "https://github.com/acme/app/pull/7#r", "from": "jweber", "excerpt": "Why?"}]}
    dr = workdir(asked)
    (dr / "prev" / "reviews").mkdir(parents=True)
    stored = {**doc, "finished_at": "2026-01-01T12:00:00Z"}
    (dr / "prev" / "reviews" / "7.json").write_text(json.dumps(stored))
    code, out = run("guard.py", dr)
    check("guard says a reply job can reuse the stored review", '"reuse": true' in out, out)
    run("open_context.py", dr, "--no-draft")
    (dr / "review.json").write_text(json.dumps({"pr": 7, "head_sha": HEAD, "reuse_previous": True, "reply_drafts": [{"comment_id": 103, "draft": "The comprehension keeps the order."}]}))
    code, out = run("finalize.py", dr)
    kept = json.loads((dr / "out" / "review_doc.json").read_text()) if code == 0 else {}
    check("a reply job keeps the stored review and adds the drafts", code == 0 and kept.get("finished_at") == "2026-01-01T12:00:00Z" and len(kept.get("reply_drafts", [])) == 1 and len(kept["findings"]) == 2, out)

    print(f"{sum(results)} of {len(results)} passed")
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
