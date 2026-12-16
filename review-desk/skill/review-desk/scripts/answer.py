#!/usr/bin/env python3
"""Apply changes agreed in a chat with the reviewer to the stored review.

Reads   <dir>/.sealed/bundle.b64, <dir>/answer.json, <dir>/prev/reviews/<id>.json (the stored review)
Writes  <dir>/out/review_doc.json
Exits 1 and prints every problem when a change does not hold up. No AI, no network.

Taking a finding away, or changing its level, costs what adding one costs: the reason and the line of code that shows it.
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from finalize import build_finding, comment_index  # noqa: E402
from lib import MAX_FINDINGS, SEVERITIES, Refs, load, load_bundle, nit_prefix, short, text_ok, unsettled, verdict_for, verdict_line  # noqa: E402

ACTIONS = ("withdraw", "reword", "add")


def main() -> None:
    d = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/review-desk")
    bundle, answer = load_bundle(d), load(d / "answer.json")
    if not bundle or answer is None:
        sys.exit("answer.json and the collected bundle must both exist in " + str(d))
    doc_id = bundle.get("doc_id") or str(bundle["pr"])
    prev = load(d / "prev" / "reviews" / f"{doc_id}.json") or load(d / "prev" / "reviews" / f"{doc_id.replace('~', '@')}.json")
    errors: list[str] = []
    files = {f["path"]: f for f in bundle["files"]}
    refs = Refs(bundle.get("checkout_dir") if bundle.get("checkout") == "ok" else None, bundle["files"])
    index = comment_index(bundle)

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

    def shown(c: dict, tag: str, what: str) -> bool:
        if text_ok(c.get("why"), 20, 400) and refs.has(c.get("confirmed_in")):
            return True
        errors.append(f"{tag}: {what} needs 'why' (20-400 characters) and 'confirmed_in', the path:line of the code that shows it "
                      f"({refs.why_not(c.get('confirmed_in'))})")
        return False

    for i, c in enumerate(changes if doc else []):
        tag, action = f"changes[{i}]", c.get("action")
        if action not in ACTIONS:
            errors.append(f"{tag}: action must be one of {ACTIONS}")
        elif action in ("withdraw", "reword"):
            f = by_id.get(c.get("finding"))
            if not f:
                errors.append(f"{tag}: {c.get('finding')!r} is not a finding id in the stored review")
            elif action == "withdraw":
                if shown(c, tag, "withdrawing a finding"):
                    f["status"], f["withdrawn_why"] = "withdrawn", short(c["why"], 400) + " (" + short(c["confirmed_in"], 160) + ")"
                    applied.append({"finding": f["id"], "n": f["n"], "action": "withdrawn"})
            elif not text_ok(c.get("comment"), 1, 600):
                errors.append(f"{tag}: a reword needs the new comment, 1-600 characters")
            else:
                severity = c.get("severity")
                if severity is not None and severity not in SEVERITIES:
                    errors.append(f"{tag}: severity must be one of {SEVERITIES}")
                    continue
                if severity not in (None, f["severity"]):
                    if not shown(c, tag, f"changing {f['severity']} to {severity}"):
                        continue
                    f["severity_was"], f["severity"] = f["severity"], severity
                f["previous_comment"] = f.get("previous_comment") or f["comment"]
                f["comment"], f["status"] = nit_prefix(c["comment"], f["severity"]), "reworded"
                applied.append({"finding": f["id"], "n": f["n"], "action": "reworded"})
        else:
            new = build_finding(c.get("finding") or {}, tag, files, refs, index, set(by_id), errors)
            if sum(1 for f in doc["findings"] if f.get("status") != "withdrawn" and not f.get("duplicate_of")) >= MAX_FINDINGS and not new["duplicate_of"]:
                errors.append(f"{tag}: the review already has {MAX_FINDINGS} findings that nobody else raised; say in your answer that this one does not fit")
            new.pop("dup_keys", None)
            new.update(n=max([f["n"] for f in doc["findings"]] + [0]) + 1, origin="chat", added_in_discussion=True)
            doc["findings"].append(new)
            by_id[new["id"]] = new
            applied.append({"finding": new["id"], "n": new["n"], "action": "added"})

    # The suggestion is worked out again from the findings as they now stand. Only its reason is written by hand.
    rec = answer.get("recommendation")
    if doc:
        before, now_ = (doc.get("recommendation") or {}).get("verdict"), verdict_for(doc["findings"], unsettled(doc.get("others")))
        before = "no_blocking_findings" if before == "approve" else before  # reviews stored before version 11
        reason = (rec or {}).get("reason")
        if rec is not None and rec.get("verdict") not in (None, now_):
            errors.append(f"the findings now give {now_}, not {rec.get('verdict')}: leave the verdict out, it is worked out")
        if reason is not None and not text_ok(reason, 5, 240):
            errors.append("recommendation.reason must be one sentence of 5-240 characters")
        elif reason is None and now_ != before:
            errors.append(f"the suggestion changes from {before} to {now_}: give recommendation.reason, one sentence naming what decides it")
        elif not errors:
            doc["recommendation"] = {"verdict": now_, "reason": (reason or (doc.get("recommendation") or {}).get("reason") or "").strip()}

    if errors:
        print(json.dumps({"ok": False, "errors": errors}, indent=1))
        sys.exit(1)

    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    out = d / "out"
    out.mkdir(parents=True, exist_ok=True)
    doc["verdict_line"] = verdict_line(doc)
    doc["discussed_at"] = now
    (out / "review_doc.json").write_text(json.dumps(doc, indent=1))
    print(json.dumps({"ok": True, "doc_id": doc_id, "changes": applied, "verdict_line": doc["verdict_line"], "out": str(out)}))


if __name__ == "__main__":
    main()
