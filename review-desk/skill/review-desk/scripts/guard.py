#!/usr/bin/env python3
"""Decide whether this run still has work to do, before any reviewing starts, and put the earlier review out of
the first pass's reach.

Reads   <dir>/code.json, <dir>/run.json, <dir>/prev/reviews/<id>.json, <dir>/prev/runs/<id>.json
Prints  {"go": true, "reuse": false} or {"go": false, "reason": "..."}
Moves   <dir>/prev/reviews and <dir>/prev/decisions into <dir>/.sealed/prev; open_context.py puts them back

A review can be started from more than one place, so the same commit is often asked for twice: this keeps the second
start from doing the whole review again. The earlier review was written with the description in view, so it is sealed
until the code-only draft is saved. `reuse` says whether a reply job can keep the stored review and only draft replies.
No AI, no network.
"""
import json
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from lib import load  # noqa: E402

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
    code, mine = load(d / "code.json"), load(d / "run.json") or {}
    if not code:
        sys.exit("code.json must exist in " + str(d) + ": run collect.py first")
    doc_id = code.get("doc_id") or str(code["pr"])

    def stored(kind: str) -> dict | None:
        for folder in (d / "prev", d / ".sealed" / "prev"):
            doc = load(folder / kind / f"{doc_id}.json") or load(folder / kind / f"{doc_id.replace('~', '@')}.json")
            if doc:
                return doc
        return None

    review, run, head = stored("reviews"), stored("runs"), code["head_sha"]
    same_head = bool(review and review.get("head_sha") == head and review.get("status") == "ready")
    reply = code.get("requested_kind") == "reply"
    reason = None
    if force:
        pass  # the reviewer pressed a button: do the review even if one exists
    elif code.get("merged") or code.get("state") == "closed":
        reason = "the PR is " + ("merged" if code.get("merged") else "closed")
    elif reply:
        pass  # reply drafts are cheap and reuse the stored review
    elif same_head:
        reason = f"a review of commit {head[:7]} is already saved (finished {review.get('finished_at')})"
    elif (run and run.get("status") == "running" and run.get("head_sha") == head
          and run.get("session") != mine.get("session")
          and (minutes_since(run.get("started_at")) or 1e9) < RUNNING_MINUTES):
        reason = f"another run started reviewing commit {head[:7]} at {run.get('started_at')}"

    for kind in ("reviews", "decisions"):
        src, dst = d / "prev" / kind, d / ".sealed" / "prev" / kind
        if src.is_dir():
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.rmtree(dst, ignore_errors=True)
            shutil.move(str(src), str(dst))
    print(json.dumps({"go": reason is None, **({"reason": reason} if reason else {"reuse": reply and same_head and not force})}))


if __name__ == "__main__":
    main()
