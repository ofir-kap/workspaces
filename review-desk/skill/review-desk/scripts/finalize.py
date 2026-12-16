#!/usr/bin/env python3
"""Check the written review against the bundle and the sealed draft, and build the document the Review Desk page reads.

Reads   <dir>/.sealed/bundle.b64, <dir>/draft_sealed.json, <dir>/review.json, optional <dir>/prev/reviews/<id>.json
Writes  <dir>/out/review_doc.json and <dir>/out/run_done.json
Exits 1 and prints every problem when the review does not hold up. No AI, no network.

What it holds the review to: a finding from the code-only draft goes away, or goes down a level, only with the line
of code that shows why; a comment from someone else is dismissed only the same way; the suggestion is worked out
from the findings and never written; and the count line says what was not covered.
"""
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from lib import (MAX_FINDINGS, SEVERITIES, SKILL_VERSION, VERDICTS, WEIGHT, Refs, check_risks, config, dup_keys, load, load_bundle,  # noqa: E402
                 nit_prefix, patch_lines, short, text_ok, to_judge, unsettled, verdict_for, verdict_line)

GROUPS = ("core", "plumbing", "tests", "mechanical", "docs", "infra")
GROUP_WEIGHT = {"core": 1.0, "plumbing": 0.6, "tests": 0.3, "mechanical": 0.1, "docs": 0.1, "infra": 0.4}
STATES = ("addressed", "not_addressed", "unclear")
CERTAINTY = ("certain", "likely", "unsure")
OUTCOMES = ("kept", "revised", "dropped", "stated_by_author")
STANCES = ("agree", "disagree", "fixed", "valid_not_this_pr", "unsure", "no_claim")
ORDER = {"blocker": 0, "should-fix": 1, "question": 2, "nit": 3}
BOT = re.compile(config()["bot_login"])


def comment_index(bundle: dict) -> dict:
    """Every existing comment a finding can be a duplicate of: inline comments, conversation comments, review summaries."""
    idx: dict = {}
    for t in bundle["threads"]:
        for c in t["comments"]:
            idx[("c", c["id"])] = {"by": c["by"], "bot": bool(BOT.search(c["by"])) or (t["bot"] and c["by"] == t["started_by"]),
                                   "url": c["url"], "body": c["body"], "thread": t["root"]}
    for c in bundle["conversation"]:
        idx[("c", c["id"])] = {"by": c["by"], "bot": bool(c["bot"] or c.get("bot_written")), "url": c["url"], "body": c["body"], "thread": None}
    for r in bundle.get("reviews") or []:
        if r.get("id") is not None:
            idx[("r", r["id"])] = {"by": r["by"], "bot": bool(r["bot"] or r.get("bot_written")), "url": r.get("url"), "body": r.get("body") or "", "thread": None}
    return idx


def build_finding(f: dict, tag: str, files: dict, refs: Refs, index: dict, taken: set, errors: list[str]) -> dict:
    """One finding, checked and shaped for the page. Used for the draft's kept findings, the review's own, and a chat's."""
    fid = f.get("id")
    if not text_ok(fid, 1, 20) or fid in taken:
        errors.append(f"{tag}: id missing or already used")
    taken.add(fid)
    if f.get("severity") not in SEVERITIES:
        errors.append(f"{tag}: severity must be one of {SEVERITIES}")
    if not text_ok(f.get("comment"), 1, 600):
        errors.append(f"{tag}: comment must be 1-600 characters")
    evidence = f.get("evidence")
    if not text_ok(evidence, 10, 500):
        errors.append(f"{tag}: evidence must say what you read that shows it, 10-500 characters, with path:line")
    elif not refs.has(evidence):
        errors.append(f"{tag}: evidence must point at the code with path:line ({refs.why_not(evidence)})")
    path, line, snippet = f.get("path"), f.get("line"), []
    general = path is None and line is None
    if general:
        pass
    elif path not in files:
        errors.append(f"{tag}: {path} is not a file in this PR")
    elif line not in files[path]["commentable"]:
        errors.append(f"{tag}: line {line} of {path} is outside the diff, so GitHub would reject the comment")
    else:
        lines = patch_lines(files[path]["patch"])
        snippet = [{"n": n, "text": lines[n], "hit": n == line} for n in range(line - 3, line + 2) if n in lines]
    keys, dup = dup_keys(f.get("duplicate_of")), None
    if f.get("duplicate_of") is not None:
        if not keys or any(k not in index for k in keys):
            errors.append(f"{tag}: duplicate_of must name existing comments of this PR: {{\"comment_id\": n}}, {{\"comment_ids\": [..]}} or {{\"review_id\": n}}")
            keys = []
        else:
            c = index[keys[0]]
            dup = {"by": c["by"], "bot": c["bot"], "url": c["url"], "excerpt": short(c["body"], 240), **({"more": len(keys) - 1} if len(keys) > 1 else {})}
    return {"id": fid, "severity": f.get("severity"), "path": path, "line": line, "side": "RIGHT", "general": general, "snippet": snippet,
            "comment": nit_prefix(f.get("comment") or "", f.get("severity")), "evidence": (evidence or "").strip() if isinstance(evidence, str) else "",
            "duplicate_of": dup, "dup_keys": keys, "default": "drop" if dup else "keep", "status": "active"}


def reply_drafts(review: dict, bundle: dict, errors: list[str]) -> list[dict]:
    drafts = []
    wanted = {n["comment_id"]: n for n in bundle["needs_my_reply"]}
    for j, r in enumerate(review.get("reply_drafts") or []):
        cid = r.get("comment_id")
        if cid not in wanted:
            errors.append(f"reply_drafts[{j}]: comment_id {cid} is not in context.json needs_my_reply")
        elif not text_ok(r.get("draft"), 1, 800):
            errors.append(f"reply_drafts[{j}]: draft must be 1-800 characters")
        else:
            n = wanted[cid]
            drafts.append({"id": f"r{cid}", "comment_id": cid, "where": n["where"], "url": n["url"], "from": n["from"],
                           "excerpt": n["excerpt"], "draft": r["draft"].strip(),
                           **({"path": n["path"], "line": n["line"]} if n["where"] == "thread" else {})})
    missing = [str(c) for c in wanted if c not in {r.get("comment_id") for r in review.get("reply_drafts") or []}]
    if missing:
        errors.append("reply_drafts: no draft for comment(s) " + ", ".join(missing) + " listed in context.json needs_my_reply")
    return drafts


def finish(d: Path, doc: dict, bundle: dict, now: str, extra: dict) -> None:
    out = d / "out"
    out.mkdir(parents=True, exist_ok=True)
    run = load(d / "run.json") or {"pr": bundle["pr"], "kind": bundle["kind"], "head_sha": bundle["head_sha"]}
    doc["session"] = run.get("session") or doc.get("session")
    (out / "review_doc.json").write_text(json.dumps(doc, indent=1))
    (out / "run_done.json").write_text(json.dumps({**run, "status": "done", "finished_at": now}))
    print(json.dumps({"ok": True, "doc_id": doc["doc_id"], "verdict_line": doc["verdict_line"], **extra, "out": str(out)}))


def fail(errors: list[str]) -> None:
    print(json.dumps({"ok": False, "errors": errors}, indent=1))
    sys.exit(1)


def main() -> None:
    d = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/review-desk")
    bundle, review = load_bundle(d), load(d / "review.json")
    if not bundle or review is None:
        sys.exit("review.json and the collected bundle must both exist in " + str(d) + ": run collect.py first")
    if not (d / "context.json").exists():
        sys.exit("context.json is missing: run open_context.py before writing the review")
    doc_id = bundle.get("doc_id") or str(bundle["pr"])
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    # The store tool spells "~" as "@" in the names of the files it saves.
    prev = load(d / "prev" / "reviews" / f"{doc_id}.json") or load(d / "prev" / "reviews" / f"{doc_id.replace('~', '@')}.json")
    errors: list[str] = []
    if review.get("pr") != bundle["pr"]:
        errors.append("pr does not match code.json")
    if review.get("head_sha") != bundle["head_sha"]:
        errors.append("head_sha does not match code.json (the PR moved: run collect.py again)")

    # A reply job on a commit that already has a stored review keeps that review as it is and only adds the reply drafts.
    if review.get("reuse_previous"):
        if bundle.get("requested_kind") != "reply":
            errors.append("reuse_previous is only for a job of kind reply")
        if not (prev and prev.get("head_sha") == bundle["head_sha"] and prev.get("status") == "ready"):
            errors.append("reuse_previous is set but there is no stored review for this exact head; write the full review")
        drafts = reply_drafts(review, bundle, errors)
        if errors:
            fail(errors)
        doc = {**prev, "reply_drafts": drafts, "replies_at": now}
        finish(d, doc, bundle, now, {"reused": True, "reply_drafts": len(drafts)})
        return

    files = {f["path"]: f for f in bundle["files"]}
    refs = Refs(bundle.get("checkout_dir") if bundle.get("checkout") == "ok" else None, bundle["files"])
    index = comment_index(bundle)
    sealed = load(d / "draft_sealed.json")
    draft = (sealed or {}).get("draft") or {}
    if not sealed:
        errors.append("draft_sealed.json is missing: the code-only draft has to be sealed by open_context.py before the review is written")
    elif hashlib.sha256(json.dumps(draft, sort_keys=True).encode()).hexdigest() != sealed.get("sha256"):
        errors.append("draft_sealed.json was changed after it was sealed. Run collect.py again and write the draft before opening the description")

    brief = review.get("brief") or {}
    what = brief.get("what")
    if not (isinstance(what, list) and 1 <= len(what) <= 3 and all(text_ok(s, 10, 320) for s in what)):
        errors.append("brief.what must be 1-3 sentences of 10-320 characters")
    for key in ("before", "after"):
        if not text_ok(brief.get(key), 5, 320):
            errors.append(f"brief.{key} must be one sentence")
    flow = brief.get("flow") or []
    if flow and not (3 <= len(flow) <= 6 and all(text_ok(s, 2, 60) for s in flow)):
        errors.append("brief.flow must be empty or 3-6 steps of at most 60 characters")
    changed = brief.get("flow_changed") or []
    if any(not isinstance(i, int) or not 0 <= i < len(flow) for i in changed):
        errors.append("brief.flow_changed must hold indexes into brief.flow")
    scenario = brief.get("scenario")
    if scenario is not None and not (isinstance(scenario, dict) and all(text_ok(scenario.get(k), 5, 300) for k in ("case", "before", "after"))):
        errors.append("brief.scenario, when given, needs case, before and after, each 5-300 characters")
    if brief.get("risk"):
        errors.append("brief.risk is not written in the second pass: reversibility and what depends on the change come from the sealed draft")

    # Reading map: the written groups first, then every file left out, in its default group.
    seen: set[str] = set()
    reading_map = []
    for g in review.get("map") or []:
        if g.get("group") not in GROUPS:
            errors.append(f"map group {g.get('group')!r} is not one of {GROUPS}")
            continue
        rows = []
        for f in g.get("files") or []:
            p = f.get("path")
            if p not in files:
                errors.append(f"map: {p} is not a file in this PR")
            elif p in seen:
                errors.append(f"map: {p} is listed twice")
            else:
                seen.add(p)
                rows.append({"path": p, "additions": files[p]["additions"], "deletions": files[p]["deletions"],
                             "note": short(f.get("note"), 200)})
        if rows:
            reading_map.append({"group": g["group"], "note": short(g.get("note"), 80), "files": rows})
    for name in GROUPS:
        rest = [f for f in bundle["files"] if f["path"] not in seen and f["group"] == name]
        if rest:
            reading_map.append({"group": name, "note": "", "files": [
                {"path": f["path"], "additions": f["additions"], "deletions": f["deletions"], "note": ""} for f in rest]})

    # --- Findings. The review writes only the ones that are new or revised; a draft finding that is kept is taken
    # from the sealed draft as it stands, so it cannot quietly change level on the way.
    drafted = {f["id"]: f for f in draft.get("findings") or []}
    taken: set = set(drafted)
    written = [build_finding(f, f"findings[{i}]", files, refs, index, taken, errors) for i, f in enumerate(review.get("findings") or [])]
    by_id = {f["id"]: f for f in written}
    ordered, rows, covered = [], [], set()
    description = " ".join((bundle.get("description_author") or bundle.get("body") or "").split()).lower()
    for i, r in enumerate(review.get("draft_resolution") or []):
        tag, did, outcome = f"draft_resolution[{i}]", r.get("draft"), r.get("outcome")
        if did not in drafted or did in covered:
            errors.append(f"{tag}: {did!r} is not a finding id of the sealed draft, or is listed twice")
            continue
        covered.add(did)
        d0, became = drafted[did], None
        if outcome not in OUTCOMES:
            errors.append(f"{tag}: outcome must be one of {OUTCOMES}")
        elif outcome == "kept":
            kept = build_finding({**d0, "duplicate_of": r.get("duplicate_of")}, tag, files, refs, index, set(), errors)
            kept["origin"] = "code"
            ordered.append(kept)
            by_id[did] = kept
            became = did
        elif outcome == "revised":
            became = r.get("finding")
            if became not in by_id or became in drafted:
                errors.append(f"{tag}: a revised draft finding must name the finding in 'findings' that it became")
                became = None
            elif not text_ok(r.get("why"), 10, 400):
                errors.append(f"{tag}: a revised draft finding needs 'why' (10-400 characters): what the second pass changed")
            else:
                new = by_id[became]
                if WEIGHT.get(new["severity"], 0) < WEIGHT[d0["severity"]] and not (text_ok(r.get("why"), 20, 400) and refs.has(r.get("confirmed_in"))):
                    errors.append(f"{tag}: {d0['severity']} became {new['severity']}. Lowering a finding needs 'why' (20-400 characters) and "
                                  f"'confirmed_in', the path:line of the code that shows it ({refs.why_not(r.get('confirmed_in'))})")
                new["origin"] = "code"
                if new not in ordered:
                    ordered.append(new)
        elif outcome == "dropped":
            if not text_ok(r.get("why"), 20, 400) or not refs.has(r.get("confirmed_in")):
                errors.append(f"{tag}: a dropped draft finding needs 'why' (20-400 characters) and 'confirmed_in', the path:line where the "
                              f"code shows the draft was wrong ({refs.why_not(r.get('confirmed_in'))}). The description saying so is not enough")
        else:  # stated_by_author
            quote = " ".join(str(r.get("quote") or "").split()).lower()
            if d0["severity"] != "nit":
                errors.append(f"{tag}: only a draft nit can be set aside because the author states it. A {d0['severity']} stays a finding, "
                              "and its comment says the author has stated it")
            elif not text_ok(r.get("quote"), 10, 300) or quote not in description:
                errors.append(f"{tag}: 'quote' must be the author's own words from the description (10-300 characters, copied exactly)")
        rows.append({"id": did, "severity": d0["severity"], "path": d0.get("path"), "line": d0.get("line"), "comment": short(d0["comment"], 400),
                     "outcome": outcome, "finding": became, "why": short(r.get("why") or r.get("quote"), 400),
                     "confirmed_in": short(r.get("confirmed_in"), 200)})
    for did in drafted:
        if did not in covered:
            errors.append(f"draft_resolution: draft finding {did} is not accounted for ({', '.join(OUTCOMES)})")
    ordered += [f for f in written if f not in ordered]

    # --- The description against the code. A mismatch the reviewer is certain of is always a finding.
    checks = []
    body = (bundle.get("description_author") if "description_author" in bundle else bundle.get("body") or "").strip()
    dc = review.get("description_check")
    if not isinstance(dc, list) or len(dc) > 30:
        errors.append("description_check must be a list of at most 30 entries (empty when the description and the code agree)")
        dc = []
    for i, c in enumerate(dc):
        tag, kind = f"description_check[{i}]", c.get("kind")
        if not text_ok(c.get("claim"), 5, 300) or not text_ok(c.get("actual"), 5, 400):
            errors.append(f"{tag}: needs 'claim' (what the description says, 5-300) and 'actual' (what the code does, 5-400)")
        if kind not in ("wrong", "missing", "unverified"):
            errors.append(f"{tag}: kind must be 'wrong' (the code does something else), 'missing' (a behaviour change the description "
                          "does not mention) or 'unverified' (a claim the code cannot settle)")
        elif kind != "unverified" and not refs.has(c.get("where")):
            errors.append(f"{tag}: 'where' must be the path:line that shows it ({refs.why_not(c.get('where'))})")
        if c.get("certainty") not in CERTAINTY:
            errors.append(f"{tag}: certainty must be one of {CERTAINTY}")
        fid = c.get("finding")
        if fid is not None and fid not in by_id:
            errors.append(f"{tag}: finding {fid!r} is not a finding id")
        elif kind == "wrong" and c.get("certainty") == "certain" and fid is None:
            errors.append(f"{tag}: you are certain the description and the code differ, so it must be raised: add a finding and name it here")
        if fid in by_id:
            by_id[fid]["description_mismatch"] = True
        checks.append({"kind": kind, "claim": short(c.get("claim"), 300), "actual": short(c.get("actual"), 400),
                       "where": short(c.get("where"), 160), "certainty": c.get("certainty"), "finding": fid})
    summary = review.get("description_summary")
    if body and not text_ok(summary, 10, 400):
        errors.append("description_summary: one or two sentences (10-400 characters) on whether the description matches the code")

    # --- A position on everything other people wrote: open threads, threads resolved with the code under them unchanged,
    # review summaries and conversation comments from people.
    judge = to_judge(bundle)
    wanted: dict = {}
    for t in judge["threads"]:
        wanted[("c", t["root"])] = ("thread", t, {("c", c["id"]) for c in t["comments"]}, f"the thread by {t['started_by']} at {t['path']}:{t['line']} (comment_id {t['root']})")
    for c in judge["conversation"]:
        wanted[("c", c["id"])] = ("conversation", c, {("c", c["id"])}, f"the conversation comment by {c['by']} (comment_id {c['id']})")
    for r in judge["reviews"]:
        wanted[("r", r["id"])] = ("review", r, {("r", r["id"])}, f"the review summary by {r['by']} (review_id {r['id']})")
    stances: dict = {}
    risks = list(draft.get("known_risks") or []) + check_risks(review.get("known_risks"), refs, "known_risks", errors)
    for i, c in enumerate(review.get("comments_check") or []):
        tag = f"comments_check[{i}]"
        key = ("r", c.get("review_id")) if c.get("review_id") is not None else ("c", c.get("comment_id"))
        if key not in wanted or key in stances:
            errors.append(f"{tag}: {key[1]} is not something that needs a position (see context.json), or is listed twice")
            continue
        kind, item, own, label = wanted[key]
        stance, fid = c.get("stance"), c.get("finding")
        if stance not in STANCES or not text_ok(c.get("note"), 5, 400):
            errors.append(f"{tag}: needs a stance from {STANCES} and a note of 5-400 characters saying what you read")
        if stance == "no_claim" and kind == "thread":
            errors.append(f"{tag}: a comment on a line of code says something about the code; no_claim is for a summary or conversation comment that does not")
        if fid is not None and fid not in by_id:
            errors.append(f"{tag}: finding {fid!r} is not a finding id")
        elif stance == "agree" and (fid is None or not own & set(by_id[fid]["dup_keys"])):
            errors.append(f"{tag}: you agree, so the problem is still in the PR: add it as a finding with duplicate_of naming this comment, "
                          "and name that finding here")
        if stance in ("disagree", "fixed") and not (text_ok(c.get("note"), 20, 400) and refs.has(c.get("confirmed_in"))):
            errors.append(f"{tag}: '{stance}' sets someone's point aside, so it needs a note of 20-400 characters and 'confirmed_in', the "
                          f"path:line of the current code that shows it ({refs.why_not(c.get('confirmed_in'))})")
        if stance == "valid_not_this_pr":
            here = c.get("here") or (f"{item['path']}:{item['line']}" if kind == "thread" else None)
            if not refs.existing(c.get("precedent")):
                errors.append(f"{tag}: valid_not_this_pr needs 'precedent', the path:line of code from before this PR that carries the same "
                              "problem. Without one the point is about this PR: agree and add the finding")
            elif text_ok(c.get("note"), 10, 300):
                risks.append({"risk": c["note"].strip(), "here": here or "", "precedent": str(c["precedent"]).strip(), "raised_by": item.get("by") or item.get("started_by")})
        if fid in by_id and own & set(by_id[fid]["dup_keys"]):
            by_id[fid].setdefault("origin", "comment")
        stances[key] = {"stance": stance, "note": short(c.get("note"), 400), "finding": fid,
                        **({"confirmed_in": short(c.get("confirmed_in"), 200)} if c.get("confirmed_in") else {})}
    for key, (kind, item, own, label) in wanted.items():
        if key not in stances:
            errors.append(f"comments_check: no position on {label}")

    # --- On a re-review: what became of each of the reviewer's own points. One that is still open is a finding.
    comments = {c["id"]: (t, c) for t in bundle["threads"] for c in t["comments"]}
    since_last = None
    if bundle["my_last_review"]:
        sl = review.get("since_last") or {}
        mine_rows, covered_roots = [], set()
        for j, m in enumerate(sl.get("my_comments") or []):
            tag, cid = f"since_last.my_comments[{j}]", m.get("comment_id")
            if cid not in comments or comments[cid][1]["by"] != bundle["me"]:
                errors.append(f"{tag}: comment_id {cid} is not one of the reviewer's comments")
                continue
            t, c = comments[cid]
            covered_roots.add(t["root"])
            if m.get("state") not in STATES:
                errors.append(f"{tag}: state must be one of {STATES}")
            fid = m.get("finding")
            if m.get("state") == "not_addressed" and t["mine"] and (fid not in by_id or not {("c", x["id"]) for x in t["comments"]} & set(by_id[fid]["dup_keys"])):
                errors.append(f"{tag}: the reviewer's point is still open, so it is a finding: add it with duplicate_of naming this comment, "
                              "and name that finding here")
            mine_rows.append({"url": c["url"], "excerpt": short(c["body"], 200), "state": m.get("state"), "note": short(m.get("note"), 200),
                              **({"finding": fid} if fid in by_id else {})})
        for t in bundle["threads"]:
            if t["mine"] and t["root"] not in covered_roots:
                errors.append(f"since_last.my_comments: the reviewer's thread at {t['path']}:{t['line']} (root {t['root']}) is not covered")
        summary_sl = sl.get("summary") or []
        if not (isinstance(summary_sl, list) and len(summary_sl) <= 5):
            errors.append("since_last.summary must be at most 5 short sentences")
            summary_sl = []
        since_last = {"last_review": bundle["my_last_review"], "summary": [short(s, 240) for s in summary_sl], "my_comments": mine_rows}

    # --- The cap counts only what nobody else has raised. What does not fit is counted, never dropped silently.
    for f in ordered:
        f.setdefault("origin", "comment" if f.get("duplicate_of") else "second pass")
    fresh = sum(1 for f in ordered if not f["duplicate_of"])
    overflow = review.get("overflow", 0)
    if fresh > MAX_FINDINGS:
        errors.append(f"at most {MAX_FINDINGS} findings that nobody else has raised: keep the most severe and put the number left out in 'overflow'")
    if not isinstance(overflow, int) or overflow < 0 or (overflow and fresh < MAX_FINDINGS):
        errors.append(f"overflow is the number of findings left out because the list is full: a whole number, above 0 only with {MAX_FINDINGS} listed")
        overflow = 0
    findings = sorted(ordered, key=lambda f: ORDER.get(f["severity"], 9))
    for n, f in enumerate(findings, 1):
        f["n"] = n

    checked = review.get("checked") or []
    if not (isinstance(checked, list) and len(checked) <= 10 and all(text_ok(s, 5, 240) for s in checked)):
        errors.append("checked must be at most 10 sentences of 5-240 characters")

    # --- What other people said, with the review's position on each, as the page shows it.
    others = []
    for t in [t for t in bundle["threads"] if not t["mine"]][-80:]:
        others.append({"where": "thread", "by": t["started_by"], "bot": t["bot"], "path": t["path"], "line": t["line"], "url": t["url"],
                       "excerpt": short(t["comments"][0]["body"], 240), "replies": len(t["comments"]) - 1,
                       "resolved": t.get("resolved"), "outdated": t.get("outdated"), **stances.get(("c", t["root"]), {})})
    for c in judge["conversation"]:
        others.append({"where": "conversation", "by": c["by"], "bot": False, "path": None, "line": None, "url": c["url"],
                       "excerpt": short(c["body"], 240), "replies": 0, "resolved": False, **stances.get(("c", c["id"]), {})})
    for r in judge["reviews"]:
        others.append({"where": "review", "by": r["by"], "bot": False, "path": None, "line": None, "url": r.get("url"),
                       "excerpt": short(r["body"], 240), "replies": 0, "resolved": False, **stances.get(("r", r["id"]), {})})

    rec = dict(review.get("recommendation") or {})
    want = verdict_for(findings, unsettled(others))
    if rec.get("verdict") not in (None, want):
        errors.append(f"recommendation: the findings give {want}, not {rec.get('verdict')}. A blocker gives request_changes; a should-fix, a question "
                      "or a comment you could not settle gives ask; otherwise no_blocking_findings. Leave the verdict out: change the findings if they are wrong")
    if not text_ok(rec.get("reason"), 5, 240):
        errors.append("recommendation.reason must be one sentence of 5-240 characters naming what decides the suggestion")

    if errors:
        fail(errors)

    # --- The first read, as sealed: what was read, how closely, and what became of each of its findings.
    listed = {r["path"]: r["read"] for r in draft.get("files") or []}
    how = {p: listed.get(p, draft.get("files_rest") or "not read") for p in files}
    risk = draft.get("risk") or {}
    first_read = {"sealed_at": sealed.get("sealed_at"), "blind": sealed.get("blind"), "by": draft.get("first_pass_by"),
                  "reading": draft.get("reading") or [],
                  "changes": [{"what": short(c.get("what"), 300), "path": c.get("path")} for c in draft.get("changes") or []],
                  "no_change_reason": short(draft.get("no_change_reason"), 300), "traced": draft.get("traced") or [],
                  "answers": {k: short(v, 400) for k, v in (draft.get("answers") or {}).items()},
                  "files_read": {k: sum(1 for v in how.values() if v == k) for k in ("full", "changed functions", "diff only")},
                  "not_read": [p for p, v in how.items() if v == "not read"], "findings": rows}

    live = [f for f in findings if not f["duplicate_of"]]
    weighted = sum((r["additions"] + r["deletions"]) * GROUP_WEIGHT[g["group"]] for g in reading_map for r in g["files"])
    for f in findings:
        f.pop("dup_keys", None)
    doc = {
        "pr": bundle["pr"], "repo": bundle["repo"], "doc_id": doc_id, "url": bundle["url"], "head_sha": bundle["head_sha"],
        "kind": bundle["kind"], "status": "ready", "finished_at": now, "skill_version": SKILL_VERSION,
        "title": bundle["title"], "author": bundle["author"], "jira": bundle["jira"], "stacked_on": bundle["stacked_on"],
        "size": bundle["size"], "requested_from_me_at": bundle["requested_from_me_at"],
        "recommendation": {"verdict": want, "reason": rec["reason"].strip()},
        "read_minutes": max(2, round(weighted / 25 + len(live))),
        "brief": {"what": [s.strip() for s in what], "before": brief["before"].strip(), "after": brief["after"].strip(),
                  "flow": flow, "flow_changed": changed,
                  "scenario": scenario and {k: scenario[k].strip() for k in ("case", "before", "after")},
                  "risk": {"reversibility": (risk.get("reversibility") or "").strip(), "recovery": short(risk.get("recovery"), 300),
                           "could_break": risk.get("could_break") or []}},
        "ticket": None, "map": reading_map, "findings": findings, "overflow": overflow + int(draft.get("overflow") or 0),
        "known_risks": risks, "checked": checked, "others": others, "since_last": since_last,
        "reply_drafts": reply_drafts(review, bundle, errors),
        "first_read": first_read, "description": {"empty": not body, "summary": short(summary, 400), "checks": checks},
        "notes": {"not_judged": judge["not_judged"], "thread_state": bundle.get("thread_state")},
    }
    if errors:  # reply drafts are checked last
        fail(errors)
    doc["verdict_line"] = verdict_line(doc)
    finish(d, doc, bundle, now, {"suggestion": want, "read_minutes": doc["read_minutes"], "findings": len(findings),
                                 "reply_drafts": len(doc["reply_drafts"])})


if __name__ == "__main__":
    main()
