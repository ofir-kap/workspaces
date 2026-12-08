#!/usr/bin/env python3
"""Check the written review against the bundle and build the document the Review Desk page reads.

Reads   <dir>/bundle.json, <dir>/review.json, optional <dir>/ticket.json, optional <dir>/prev/reviews/<pr>.json
Writes  <dir>/out/review_doc.json and <dir>/out/run_done.json
Exits 1 and prints every problem when the review does not hold up. No AI, no network.
"""
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

SKILL_VERSION = "8"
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


def verdict_problems(findings: list, verdict: str) -> list[str]:
    """Why this suggestion does not fit the findings. Every open finding counts, whoever raised it first:
    a point a bot already made is not posted again, but it still stands in the way of an approval."""
    open_ = [f for f in findings if f.get("status") != "withdrawn"]
    ids = lambda *sev: ", ".join(f["id"] for f in open_ if f["severity"] in sev)
    if ids("blocker") and verdict != "request_changes":
        return [f"there is a blocker ({ids('blocker')}), so the verdict must be request_changes (or lower the finding's severity)"]
    if ids("should-fix", "question") and verdict == "approve":
        return [f"{ids('should-fix', 'question')} is still open, so the verdict cannot be approve, even when someone else already "
                "raised it: use ask, or lower the finding to a nit if it should not hold the merge"]
    if verdict == "request_changes" and not ids("blocker", "should-fix"):
        return ["request_changes needs at least one blocker or should-fix finding"]
    return []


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

    reuse = bool(review.get("reuse_previous"))
    if reuse and not (prev and prev.get("head_sha") == bundle["head_sha"]):
        errors.append("reuse_previous is set but there is no stored review for this exact head; write the full review")
        reuse = False
    src = prev if reuse else review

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
    if not text_ok(risk.get("reversibility"), 2, 200):
        errors.append("brief.risk.reversibility is missing")
    could = risk.get("could_break") or []
    if not (isinstance(could, list) and len(could) <= 3 and all(text_ok(s, 5, 240) for s in could)):
        errors.append("brief.risk.could_break must be at most 3 short sentences")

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
    if len(src.get("findings") or []) > 7:
        errors.append("at most 7 findings: keep the ones that matter most")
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
        if not text_ok(f.get("intent_check"), 5, 400):
            errors.append(f"{tag}: intent_check must say in a sentence why this stands against the ticket and the PR's notes")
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
                         "intent_check": (f.get("intent_check") or "").strip(), "duplicate_of": dup,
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

    rec = src.get("recommendation") or {}
    if rec.get("verdict") not in VERDICTS:
        errors.append(f"recommendation.verdict must be one of {VERDICTS}")
    elif not reuse:  # a stored review that is only being reused for reply drafts was accepted under the rules of its day
        errors.extend("recommendation: " + e for e in verdict_problems(findings, rec["verdict"]))
    if not text_ok(rec.get("reason"), 5, 240):
        errors.append("recommendation.reason must be one sentence of 5-240 characters")

    checked = src.get("checked") or []
    if not (isinstance(checked, list) and len(checked) <= 5 and all(text_ok(s, 5, 200) for s in checked)):
        errors.append("checked must be at most 5 sentences of 5-200 characters")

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
               "excerpt": short(t["comments"][0]["body"], 240), "replies": len(t["comments"]) - 1}
              for t in bundle["threads"] if not t["mine"]][-40:]
    doc = {
        "pr": bundle["pr"], "repo": bundle["repo"], "doc_id": doc_id, "url": bundle["url"], "head_sha": bundle["head_sha"],
        "kind": bundle["kind"], "status": "ready", "finished_at": now, "skill_version": SKILL_VERSION,
        "title": bundle["title"], "author": bundle["author"], "jira": bundle["jira"], "stacked_on": bundle["stacked_on"],
        "size": bundle["size"], "requested_from_me_at": bundle["requested_from_me_at"],
        "recommendation": {"verdict": rec["verdict"], "reason": rec["reason"].strip()},
        "verdict_line": verdict_line(findings, since_last), "read_minutes": max(2, round(weighted / 25 + len(live))),
        "brief": {"what": [s.strip() for s in what], "before": brief["before"].strip(), "after": brief["after"].strip(),
                  "flow": flow, "flow_changed": changed,
                  "risk": {"reversibility": risk["reversibility"].strip(), "recovery": short(risk.get("recovery"), 300),
                           "could_break": could}},
        "ticket": (prev or {}).get("ticket") if reuse else (ticket and {"key": ticket.get("key"), "summary": short(ticket.get("summary"), 200),
                                                                         "intent": short(src.get("ticket_intent"), 400)}),
        "map": reading_map, "findings": findings, "checked": checked, "others": others, "since_last": since_last, "reply_drafts": drafts,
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
