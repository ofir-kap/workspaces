#!/usr/bin/env python3
"""Check the written review against the bundle and build the document the Review Desk page reads.

Reads   <dir>/bundle.json, <dir>/draft_sealed.json, <dir>/review.json, optional <dir>/ticket.json,
        optional <dir>/prev/reviews/<pr>.json
Writes  <dir>/out/review_doc.json and <dir>/out/run_done.json
Exits 1 and prints every problem when the review does not hold up. No AI, no network.
"""
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

SKILL_VERSION = "9"
SEVERITIES = ("blocker", "should-fix", "nit", "question")
VERDICTS = ("approve", "ask", "request_changes")
GROUPS = ("core", "plumbing", "tests", "mechanical", "docs", "infra")
WEIGHT = {"core": 1.0, "plumbing": 0.6, "tests": 0.3, "mechanical": 0.1, "docs": 0.1, "infra": 0.4}
STATES = ("addressed", "not_addressed", "unclear")


def load(path: Path) -> dict | None:
    if not path.exists():
        return None
    doc = json.loads(path.read_text())
    return doc.get("data", doc) if isinstance(doc, dict) else None


def short(text: str | None, n: int = 280) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= n else text[: n - 1] + "…"


def patch_lines(patch: str | None) -> dict[int, str]:
    lines, n = {}, 0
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


def plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


MAX_FINDINGS = 25
CERTAINTY = ("certain", "likely", "unsure")
OUTCOMES = ("kept", "revised", "dropped")
STANCES = ("agree", "disagree", "fixed", "unsure")
MAX_THREADS = 40


def second_pass(src: dict, draft: dict, sealed: dict | None, bundle: dict, by_id: dict, errors: list[str]):
    """Check the three things the second pass adds to the code-only draft, and shape them for the page:
    what became of each draft finding, how the description compares with the code, and a stance on every
    open comment from someone else."""
    # 1. Every finding of the code-only draft is accounted for. One is dropped only when code shows it was wrong.
    rows, covered = [], set()
    drafted = {f["id"]: f for f in draft.get("findings") or []}
    for i, r in enumerate(src.get("draft_resolution") or []):
        tag, did = f"draft_resolution[{i}]", r.get("draft")
        if did not in drafted or did in covered:
            errors.append(f"{tag}: {did!r} is not a finding id of the sealed draft, or is listed twice")
            continue
        covered.add(did)
        outcome = r.get("outcome")
        if outcome not in OUTCOMES:
            errors.append(f"{tag}: outcome must be one of {OUTCOMES}")
        elif outcome == "dropped":
            if not text_ok(r.get("why"), 20, 400) or not text_ok(r.get("confirmed_in"), 5, 200):
                errors.append(f"{tag}: a dropped draft finding needs 'why' (20-400 characters) and 'confirmed_in', the file and "
                              "line where the code shows the draft was wrong. The description saying so is not enough")
        elif r.get("finding") not in by_id:
            errors.append(f"{tag}: outcome {outcome} must name the finding it became")
        elif outcome == "revised" and not text_ok(r.get("why"), 10, 400):
            errors.append(f"{tag}: a revised draft finding needs 'why': what the second pass changed")
        if r.get("finding") in by_id:
            by_id[r["finding"]].setdefault("origin", "code")
        d0 = drafted[did]
        rows.append({"id": did, "severity": d0["severity"], "path": d0.get("path"), "line": d0.get("line"), "comment": short(d0["comment"], 400),
                     "outcome": outcome, "finding": r.get("finding") if outcome != "dropped" else None,
                     "why": short(r.get("why"), 400), "confirmed_in": short(r.get("confirmed_in"), 200)})
    for did in drafted:
        if did not in covered:
            errors.append(f"draft_resolution: draft finding {did} is not accounted for (kept, revised or dropped)")
    first_read = sealed and {"sealed_at": sealed.get("sealed_at"), "reading": draft.get("reading") or [],
                             "changes": [{"what": short(c.get("what"), 300), "path": c.get("path")} for c in draft.get("changes") or []],
                             "traced": draft.get("traced") or [], "findings": rows}

    # 2. The description against the code. A mismatch the reviewer is certain of is always a finding.
    checks = []
    body = (bundle.get("body") or "").strip()
    dc = src.get("description_check")
    if not isinstance(dc, list) or len(dc) > 30:
        errors.append("description_check must be a list of at most 30 entries (empty when the description and the code agree)")
        dc = []
    for i, c in enumerate(dc):
        tag = f"description_check[{i}]"
        if not text_ok(c.get("claim"), 5, 300) or not text_ok(c.get("actual"), 5, 400):
            errors.append(f"{tag}: needs 'claim' (what the description says, 5-300) and 'actual' (what the code does, 5-400)")
        if c.get("kind") not in ("wrong", "missing"):
            errors.append(f"{tag}: kind must be 'wrong' (the code does something else) or 'missing' (a behaviour change the description does not mention)")
        if c.get("certainty") not in CERTAINTY:
            errors.append(f"{tag}: certainty must be one of {CERTAINTY}")
        fid = c.get("finding")
        if fid is not None and fid not in by_id:
            errors.append(f"{tag}: finding {fid!r} is not a finding id")
        elif c.get("certainty") == "certain" and fid is None:
            errors.append(f"{tag}: you are certain the description and the code differ, so it must be raised: add a finding and name it here")
        if fid in by_id:
            by_id[fid]["description_mismatch"] = True
        checks.append({"kind": c.get("kind"), "claim": short(c.get("claim"), 300), "actual": short(c.get("actual"), 400),
                       "where": short(c.get("where"), 160), "certainty": c.get("certainty"), "finding": fid})
    summary = src.get("description_summary")
    if body and not text_ok(summary, 10, 400):
        errors.append("description_summary: one or two sentences (10-400 characters) on whether the description matches the code")
    description = {"empty": not body, "summary": short(summary, 400), "checks": checks}

    # 3. A stance on every open thread someone else started (the newest ones when there are very many).
    open_threads = [t for t in bundle["threads"] if not t["mine"] and t.get("resolved") is not True][-MAX_THREADS:]
    wanted = {t["root"]: t for t in open_threads}
    stances: dict[int, dict] = {}
    for i, c in enumerate(src.get("comments_check") or []):
        tag, cid = f"comments_check[{i}]", c.get("comment_id")
        if cid not in wanted:
            errors.append(f"{tag}: {cid} is not the first comment of an open thread from someone else")
            continue
        if c.get("stance") not in STANCES or not text_ok(c.get("note"), 5, 300):
            errors.append(f"{tag}: needs a stance from {STANCES} and a note of 5-300 characters saying what you read")
        fid = c.get("finding")
        if fid is not None and fid not in by_id:
            errors.append(f"{tag}: finding {fid!r} is not a finding id")
        elif c.get("stance") == "agree":
            thread_ids = {x["id"] for x in wanted[cid]["comments"]}
            if fid is None or by_id[fid].get("duplicate_comment_id") not in thread_ids:
                errors.append(f"{tag}: you agree and the thread is still open, so the problem is still in the PR: add it as a finding "
                              "with duplicate_of set to this comment, and name that finding here")
        if fid in by_id and by_id[fid].get("duplicate_comment_id") in {x["id"] for x in wanted[cid]["comments"]}:
            by_id[fid].setdefault("origin", "comment")
        stances[cid] = {"stance": c.get("stance"), "note": short(c.get("note"), 300), "finding": fid}
    for cid, t in wanted.items():
        if cid not in stances:
            errors.append(f"comments_check: no stance on the open thread by {t['started_by']} at {t['path']}:{t['line']} (comment_id {cid})")
    for f in by_id.values():
        f.setdefault("origin", "comment" if f.get("duplicate_of") else "second pass")
    return first_read, description, stances


def verdict_for(findings: list) -> str:
    """The suggestion, worked out from the open findings alone. Every open finding counts, whoever raised it first:
    a point a bot already made is not posted again, but it still stands in the way of an approval."""
    open_ = [f for f in findings if f.get("status") != "withdrawn"]
    if any(f["severity"] == "blocker" or (f["severity"] == "should-fix" and f.get("live_on_merge")) for f in open_):
        return "request_changes"
    if any(f["severity"] in ("should-fix", "question") for f in open_):
        return "ask"
    return "approve"


def verdict_problems(findings: list, verdict: str | None) -> list[str]:
    """Why a written suggestion does not fit the findings. Leaving the verdict out is fine: it is worked out."""
    want = verdict_for(findings)
    if verdict in (None, want):
        return []
    return [f"the findings give {want}, not {verdict}: a blocker, or a should-fix that is live on merge, means request_changes; "
            "any other should-fix or question means ask; otherwise approve. Change the findings if they are wrong, not the verdict"]


def verdict_line(findings: list, since_last: dict | None) -> str:
    """The one-line count shown on the card. Computed, never written by hand."""
    # A finding someone else already raised is not posted again, but the problem is still open:
    # it counts here, marked as already raised, so the line never reads "Safe to approve" over it.
    open_ = [f for f in findings if f.get("status") != "withdrawn"]
    live = [f for f in open_ if not f.get("duplicate_of")]
    count = lambda fs, *sev: sum(1 for f in fs if f["severity"] in sev)
    b, c, n = count(open_, "blocker"), count(open_, "should-fix", "question"), count(live, "nit")
    raised = count(open_, "blocker", "should-fix", "question") - count(live, "blocker", "should-fix", "question")
    note = "" if not raised else " (already raised)" if raised == b + c else f" ({raised} already raised)"
    parts = ([plural(b, "blocker")] if b else []) + ([plural(c, "thing") + " to check"] if c else [])
    if not parts:
        parts = ["Safe to approve"]
    else:
        parts[-1] += note
    if n:
        parts.append(plural(n, "nit"))
    if since_last and since_last.get("my_comments"):
        done = sum(1 for m in since_last["my_comments"] if m["state"] == "addressed")
        parts.insert(0, f"{done} of {len(since_last['my_comments'])} of your comments addressed")
    return " · ".join(parts)


def text_ok(value: object, lo: int, hi: int) -> bool:
    return isinstance(value, str) and lo <= len(value.strip()) <= hi


def main() -> None:
    d = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/review-desk")
    bundle, review = load(d / "bundle.json"), load(d / "review.json")
    if not bundle or review is None:
        sys.exit("bundle.json and review.json must both exist in " + str(d))
    doc_id = bundle.get("doc_id") or str(bundle["pr"])
    # The store tool spells "~" as "@" in the names of the files it saves.
    prev = load(d / "prev" / "reviews" / f"{doc_id}.json") or load(d / "prev" / "reviews" / f"{doc_id.replace('~', '@')}.json")
    ticket = load(d / "ticket.json")
    errors: list[str] = []
    files = {f["path"]: f for f in bundle["files"]}
    comments = {c["id"]: (t, c) for t in bundle["threads"] for c in t["comments"]}
    convo = {c["id"]: c for c in bundle["conversation"]}

    if review.get("pr") != bundle["pr"]:
        errors.append("pr does not match the bundle")
    if review.get("head_sha") != bundle["head_sha"]:
        errors.append("head_sha does not match the bundle (the PR moved: run collect.py again)")

    sealed = load(d / "draft_sealed.json")
    draft = (sealed or {}).get("draft") or {}
    reuse = bool(review.get("reuse_previous"))
    if reuse and not (prev and prev.get("head_sha") == bundle["head_sha"]):
        errors.append("reuse_previous is set but there is no stored review for this exact head; write the full review")
        reuse = False
    src = prev if reuse else review
    if not reuse and not sealed:
        errors.append("draft_sealed.json is missing: the code-only draft has to be sealed by open_context.py before the review is written")

    brief = src.get("brief") or {}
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
    risk = brief.get("risk") or {}
    if not text_ok(risk.get("reversibility"), 2, 400):
        errors.append("brief.risk.reversibility must be 2-400 characters: your own answer, from the code, to what a revert breaks")
    could = risk.get("could_break") or []
    if not (isinstance(could, list) and len(could) <= 5 and all(text_ok(s, 5, 240) for s in could)):
        errors.append("brief.risk.could_break must be at most 5 short sentences")
    scenario = brief.get("scenario")
    if scenario is not None and not (isinstance(scenario, dict) and all(text_ok(scenario.get(k), 5, 300) for k in ("case", "before", "after"))):
        errors.append("brief.scenario, when given, needs case, before and after, each 5-300 characters")

    # Reading map: the written groups first, then every file left out, in its default group.
    seen: set[str] = set()
    reading_map = []
    for g in src.get("map") or []:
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

    findings, ids = [], set()
    if len(src.get("findings") or []) > MAX_FINDINGS:
        errors.append(f"at most {MAX_FINDINGS} findings: merge the ones that are the same problem in several places")
    for i, f in enumerate(src.get("findings") or []):
        tag = f"findings[{i}]"
        fid = f.get("id")
        if not text_ok(fid, 1, 20) or fid in ids:
            errors.append(f"{tag}: id missing or repeated")
        ids.add(fid)
        if f.get("severity") not in SEVERITIES:
            errors.append(f"{tag}: severity must be one of {SEVERITIES}")
        if not text_ok(f.get("comment"), 1, 600):
            errors.append(f"{tag}: comment must be 1-600 characters")
        live_on_merge = f.get("live_on_merge")
        if not reuse and f.get("severity") in ("blocker", "should-fix") and not isinstance(live_on_merge, bool):
            errors.append(f"{tag}: a {f.get('severity')} needs live_on_merge: true when it takes effect as soon as this merges "
                          "(with every flag the PR adds left off), false when it only happens behind a flag that is off")
        evidence = f.get("evidence") or f.get("intent_check")
        if not text_ok(evidence, 10, 500):
            errors.append(f"{tag}: evidence must say what you read that shows it, 10-500 characters, with file and line")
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
        dup = None
        if reuse:
            dup = f.get("duplicate_of")
        elif f.get("duplicate_of") is not None:
            cid = (f["duplicate_of"] or {}).get("comment_id")
            if cid in comments:
                c = comments[cid][1]
                dup = {"by": c["by"], "bot": c["by"].endswith(("[bot]", "-bot")), "url": c["url"], "excerpt": short(c["body"], 240)}
            elif cid in convo:
                c = convo[cid]
                dup = {"by": c["by"], "bot": c["bot"], "url": c["url"], "excerpt": short(c["body"], 240)}
            else:
                errors.append(f"{tag}: duplicate_of.comment_id {cid} is not a comment on this PR")
        comment = (f.get("comment") or "").strip()
        if f.get("severity") == "nit" and not comment.lower().startswith("nit"):
            comment = "Nit: " + comment[:1].lower() + comment[1:]
        findings.append({"id": fid, "n": i + 1, "severity": f.get("severity"), "path": path, "line": line, "side": "RIGHT",
                         "general": general, "snippet": snippet or f.get("snippet") or [], "comment": comment,
                         "evidence": (evidence or "").strip(), "live_on_merge": bool(live_on_merge), "duplicate_of": dup,
                         "duplicate_comment_id": None if reuse else (f.get("duplicate_of") or {}).get("comment_id"),
                         "default": "drop" if dup else "keep", "status": f.get("status", "active"),
                         **({"previous_comment": f["previous_comment"]} if f.get("previous_comment") else {})})

    since_last = None
    if bundle["my_last_review"]:
        sl = src.get("since_last") or {}
        rows = []
        if reuse:
            rows = sl.get("my_comments") or []
        else:
            for j, m in enumerate(sl.get("my_comments") or []):
                cid = m.get("comment_id")
                if cid not in comments or comments[cid][1]["by"] != bundle["me"]:
                    errors.append(f"since_last.my_comments[{j}]: comment_id {cid} is not one of the reviewer's comments")
                    continue
                if m.get("state") not in STATES:
                    errors.append(f"since_last.my_comments[{j}]: state must be one of {STATES}")
                c = comments[cid][1]
                rows.append({"url": c["url"], "excerpt": short(c["body"], 200), "state": m.get("state"), "note": short(m.get("note"), 200)})
        if not reuse:
            covered = {comments[m["comment_id"]][0]["root"] for m in sl.get("my_comments") or [] if m.get("comment_id") in comments}
            for t in bundle["threads"]:
                if t["mine"] and t["root"] not in covered:
                    errors.append(f"since_last.my_comments: the reviewer's thread at {t['path']}:{t['line']} (root {t['root']}) is not covered")
        summary = sl.get("summary") or []
        if not (isinstance(summary, list) and len(summary) <= 5):
            errors.append("since_last.summary must be at most 5 short sentences")
        since_last = {"last_review": bundle["my_last_review"], "summary": [short(s, 240) for s in summary], "my_comments": rows}

    rec = dict(src.get("recommendation") or {})
    if reuse:  # a stored review that is only being reused for reply drafts keeps the suggestion it was saved with
        if rec.get("verdict") not in VERDICTS:
            errors.append(f"the stored review has no usable recommendation; write the full review")
    else:
        errors.extend("recommendation: " + e for e in verdict_problems(findings, rec.get("verdict")))
        rec["verdict"] = verdict_for(findings)
    if not text_ok(rec.get("reason"), 5, 240):
        errors.append("recommendation.reason must be one sentence of 5-240 characters naming the finding that decides it")

    checked = src.get("checked") or []
    if not (isinstance(checked, list) and len(checked) <= 10 and all(text_ok(s, 5, 240) for s in checked)):
        errors.append("checked must be at most 10 sentences of 5-240 characters")

    first_read, description, stances = (prev or {}).get("first_read"), (prev or {}).get("description"), {}
    if not reuse:
        by_id = {f["id"]: f for f in findings}
        first_read, description, stances = second_pass(src, draft, sealed, bundle, by_id, errors)

    drafts = []
    wanted = {n["comment_id"]: n for n in bundle["needs_my_reply"]}
    for j, r in enumerate(review.get("reply_drafts") or []):
        cid = r.get("comment_id")
        if cid not in wanted:
            errors.append(f"reply_drafts[{j}]: comment_id {cid} is not in bundle.needs_my_reply")
        elif not text_ok(r.get("draft"), 1, 800):
            errors.append(f"reply_drafts[{j}]: draft must be 1-800 characters")
        else:
            n = wanted[cid]
            drafts.append({"id": f"r{cid}", "comment_id": cid, "where": n["where"], "url": n["url"], "from": n["from"],
                           "excerpt": n["excerpt"], "draft": r["draft"].strip(),
                           **({"path": n["path"], "line": n["line"]} if n["where"] == "thread" else {})})
    missing = [str(c) for c in wanted if c not in {r.get("comment_id") for r in review.get("reply_drafts") or []}]
    if missing:
        errors.append("reply_drafts: no draft for comment(s) " + ", ".join(missing) + " listed in bundle.needs_my_reply")

    if errors:
        print(json.dumps({"ok": False, "errors": errors}, indent=1))
        sys.exit(1)

    live = [f for f in findings if f["status"] != "withdrawn" and not f["duplicate_of"]]
    weighted = sum((r["additions"] + r["deletions"]) * WEIGHT[g["group"]] for g in reading_map for r in g["files"])
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    others = [{"by": t["started_by"], "bot": t["bot"], "path": t["path"], "line": t["line"], "url": t["url"],
               "excerpt": short(t["comments"][0]["body"], 240), "replies": len(t["comments"]) - 1,
               "resolved": t.get("resolved"), "outdated": t.get("outdated"), **stances.get(t["root"], {})}
              for t in bundle["threads"] if not t["mine"]][-60:]
    if reuse:
        others = (prev or {}).get("others") or others
    for f in findings:
        f.pop("duplicate_comment_id", None)
    doc = {
        "pr": bundle["pr"], "repo": bundle["repo"], "doc_id": doc_id, "url": bundle["url"], "head_sha": bundle["head_sha"],
        "kind": bundle["kind"], "status": "ready", "finished_at": now, "skill_version": SKILL_VERSION,
        "title": bundle["title"], "author": bundle["author"], "jira": bundle["jira"], "stacked_on": bundle["stacked_on"],
        "size": bundle["size"], "requested_from_me_at": bundle["requested_from_me_at"],
        "recommendation": {"verdict": rec["verdict"], "reason": rec["reason"].strip()},
        "verdict_line": verdict_line(findings, since_last), "read_minutes": max(2, round(weighted / 25 + len(live))),
        "brief": {"what": [s.strip() for s in what], "before": brief["before"].strip(), "after": brief["after"].strip(),
                  "flow": flow, "flow_changed": changed,
                  "scenario": scenario and {k: scenario[k].strip() for k in ("case", "before", "after")},
                  "risk": {"reversibility": risk["reversibility"].strip(), "recovery": short(risk.get("recovery"), 300),
                           "could_break": could}},
        "ticket": (prev or {}).get("ticket") if reuse else (ticket and {"key": ticket.get("key"), "summary": short(ticket.get("summary"), 200),
                                                                         "intent": short(src.get("ticket_intent"), 400)}),
        "map": reading_map, "findings": findings, "checked": checked, "others": others, "since_last": since_last, "reply_drafts": drafts,
        "first_read": first_read, "description": description,
    }
    out = d / "out"
    out.mkdir(parents=True, exist_ok=True)
    (out / "review_doc.json").write_text(json.dumps(doc, indent=1))
    run = load(d / "run.json") or {"pr": bundle["pr"], "kind": bundle["kind"], "head_sha": bundle["head_sha"]}
    doc["session"] = run.get("session")
    (out / "review_doc.json").write_text(json.dumps(doc, indent=1))
    (out / "run_done.json").write_text(json.dumps({**run, "status": "done", "finished_at": now}))
    print(json.dumps({"ok": True, "doc_id": doc_id, "verdict_line": doc["verdict_line"], "read_minutes": doc["read_minutes"],
                      "findings": len(findings), "reply_drafts": len(drafts), "out": str(out)}))


if __name__ == "__main__":
    main()
