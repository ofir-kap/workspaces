#!/usr/bin/env python3
"""Apply changes agreed in a chat with the reviewer to the stored review.

Reads   <dir>/bundle.json, <dir>/answer.json, <dir>/prev/reviews/<id>.json (the stored review)
Writes  <dir>/out/review_doc.json
Exits 1 and prints every problem when a change does not hold up. No AI, no network.
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from finalize import SEVERITIES, VERDICTS, load, patch_lines, text_ok, verdict_line  # noqa: E402

ACTIONS = ("withdraw", "reword", "add")


def main() -> None:
    d = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/review-desk")
    bundle, answer = load(d / "bundle.json"), load(d / "answer.json")
    if not bundle or answer is None:
        sys.exit("bundle.json and answer.json must both exist in " + str(d))
    doc_id = bundle.get("doc_id") or str(bundle["pr"])
    prev = load(d / "prev" / "reviews" / f"{doc_id}.json") or load(d / "prev" / "reviews" / f"{doc_id.replace('~', '@')}.json")
    errors: list[str] = []
    files = {f["path"]: f for f in bundle["files"]}

    changes = answer.get("changes") or []
    if not changes and answer.get("recommendation") is None:
        errors.append("nothing to apply: give at least one change or a new recommendation")
    if not prev:
        errors.append("there is no stored review for this PR to change: fetch reviews/<id> into prev/ first")
    if len(changes) > 5:
        errors.append("at most 5 changes in one answer")
    doc = json.loads(json.dumps(prev)) if prev else None
    by_id = {f["id"]: f for f in (doc or {}).get("findings", [])}
    applied = []
    for i, c in enumerate(changes if doc else []):
        tag, action = f"changes[{i}]", c.get("action")
        if action not in ACTIONS:
            errors.append(f"{tag}: action must be one of {ACTIONS}")
        elif action in ("withdraw", "reword"):
            f = by_id.get(c.get("finding"))
            if not f:
                errors.append(f"{tag}: {c.get('finding')!r} is not a finding id in the stored review")
            elif action == "withdraw":
                f["status"] = "withdrawn"
                applied.append({"finding": f["id"], "n": f["n"], "action": "withdrawn"})
            elif not text_ok(c.get("comment"), 1, 600):
                errors.append(f"{tag}: a reword needs the new comment, 1-600 characters")
            else:
                f["previous_comment"] = f.get("previous_comment") or f["comment"]
                text = c["comment"].strip()
                if f["severity"] == "nit" and not text.lower().startswith("nit"):
                    text = "Nit: " + text[:1].lower() + text[1:]
                f["comment"], f["status"] = text, "reworded"
                applied.append({"finding": f["id"], "n": f["n"], "action": "reworded"})
        else:
            n = c.get("finding") or {}
            fid, path, line = n.get("id"), n.get("path"), n.get("line")
            general, snippet = path is None and line is None, []
            if not text_ok(fid, 1, 20) or fid in by_id:
                errors.append(f"{tag}: the new finding needs an id that is not used yet")
            if n.get("severity") not in SEVERITIES:
                errors.append(f"{tag}: severity must be one of {SEVERITIES}")
            if not text_ok(n.get("comment"), 1, 600) or not text_ok(n.get("intent_check"), 5, 400):
                errors.append(f"{tag}: the new finding needs a comment (1-600) and an intent_check (5-400)")
            if not general and path not in files:
                errors.append(f"{tag}: {path} is not a file in this PR")
            elif not general and line not in files[path]["commentable"]:
                errors.append(f"{tag}: line {line} of {path} is outside the diff")
            elif not general:
                lines = patch_lines(files[path]["patch"])
                snippet = [{"n": k, "text": lines[k], "hit": k == line} for k in range(line - 3, line + 2) if k in lines]
            if len(doc["findings"]) >= 9:
                errors.append(f"{tag}: the review already has {len(doc['findings'])} findings; withdraw one before adding")
            comment = (n.get("comment") or "").strip()
            if n.get("severity") == "nit" and not comment.lower().startswith("nit"):
                comment = "Nit: " + comment[:1].lower() + comment[1:]
            new = {"id": fid, "n": max([f["n"] for f in doc["findings"]] + [0]) + 1, "severity": n.get("severity"),
                   "path": path, "line": line, "side": "RIGHT", "general": general, "snippet": snippet, "comment": comment,
                   "intent_check": (n.get("intent_check") or "").strip(), "duplicate_of": None, "default": "keep",
                   "status": "active", "added_in_discussion": True}
            doc["findings"].append(new)
            by_id[fid] = new
            applied.append({"finding": fid, "n": new["n"], "action": "added"})

    rec = answer.get("recommendation")
    if rec is not None and doc:
        if rec.get("verdict") not in VERDICTS or not text_ok(rec.get("reason"), 5, 240):
            errors.append(f"recommendation needs a verdict from {VERDICTS} and a one-sentence reason")
        else:
            doc["recommendation"] = {"verdict": rec["verdict"], "reason": rec["reason"].strip()}
    if doc:
        live = [f for f in doc["findings"] if f.get("status") != "withdrawn" and not f.get("duplicate_of")]
        verdict = (doc.get("recommendation") or {}).get("verdict")
        if any(f["severity"] == "blocker" for f in live) and verdict != "request_changes":
            errors.append("there is a blocker among the findings, so recommendation.verdict must be request_changes")
        if verdict == "request_changes" and not any(f["severity"] in ("blocker", "should-fix") for f in live):
            errors.append("recommendation is request_changes but no blocker or should-fix is left: send a new recommendation")

    if errors:
        print(json.dumps({"ok": False, "errors": errors}, indent=1))
        sys.exit(1)

    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    out = d / "out"
    out.mkdir(parents=True, exist_ok=True)
    doc["verdict_line"] = verdict_line(doc["findings"], doc.get("since_last"))
    doc["discussed_at"] = now
    (out / "review_doc.json").write_text(json.dumps(doc, indent=1))
    print(json.dumps({"ok": True, "doc_id": doc_id, "changes": applied, "verdict_line": doc["verdict_line"], "out": str(out)}))


if __name__ == "__main__":
    main()
