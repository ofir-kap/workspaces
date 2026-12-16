#!/usr/bin/env python3
"""Decide whether this run still has work to do, before any reviewing starts.

Reads   <dir>/code.json, <dir>/run.json, <dir>/prev/reviews/<id>.json, <dir>/prev/runs/<id>.json
Prints  {"go": true} or {"go": false, "reason": "..."}
A review can be started from more than one place (the Review Desk page, the Gmail listener, a button).
This keeps the second start for the same commit from doing the whole review again. No AI, no network.
"""
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from finalize import load  # noqa: E402

RUNNING_MINUTES = 15  # a run marked started longer ago than this is taken to have died


def minutes_since(iso: str | None) -> float | None:
    try:
        then = datetime.strptime(iso or "", "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return None
    return (datetime.now(timezone.utc) - then).total_seconds() / 60


def main() -> None:
    args = [a for a in sys.argv[1:] if a != "--force"]
    force = "--force" in sys.argv[1:]
    d = Path(args[0] if args else "/tmp/review-desk")
    bundle, mine = load(d / "code.json") or load(d / "bundle.json"), load(d / "run.json") or {}
    if not bundle:
        sys.exit("code.json must exist in " + str(d) + ": run collect.py first")
    doc_id = bundle.get("doc_id") or str(bundle["pr"])

    def stored(kind: str) -> dict | None:
        return load(d / "prev" / kind / f"{doc_id}.json") or load(d / "prev" / kind / f"{doc_id.replace('~', '@')}.json")

    review, run, head = stored("reviews"), stored("runs"), bundle["head_sha"]
    reason = None
    if force:
        pass  # the reviewer pressed a button: do the review even if one exists
    elif bundle.get("requested_kind") == "reply":
        pass  # reply drafts are cheap and reuse the stored review
    elif review and review.get("head_sha") == head and review.get("status") == "ready":
        reason = f"a review of commit {head[:7]} is already saved (finished {review.get('finished_at')})"
    elif (run and run.get("status") == "running" and run.get("head_sha") == head
          and run.get("session") != mine.get("session")
          and (minutes_since(run.get("started_at")) or 1e9) < RUNNING_MINUTES):
        reason = f"another run started reviewing commit {head[:7]} at {run.get('started_at')}"
    print(json.dumps({"go": reason is None, **({"reason": reason} if reason else {})}))


if __name__ == "__main__":
    main()
