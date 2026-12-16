#!/usr/bin/env python3
"""Score review runs against a set of PRs with known defects. No AI, no network.

Usage:  score.py <evalset.json> <runs dir>
The runs directory holds runs/<pr>/<n>/draft_sealed.json and runs/<pr>/<n>/out/review_doc.json, one folder per run.
"""
import json
import sys
from pathlib import Path

NEAR = 5  # a finding within this many lines of a recorded defect range counts as on it


def on_defect(finding: dict, defect: list[dict]) -> bool:
    for d in defect:
        if finding.get("path") != d["path"]:
            continue
        if "from" not in d or finding.get("line") is None:
            return True
        if d["from"] - NEAR <= finding["line"] <= d.get("to", d["from"]) + NEAR:
            return True
    return False


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    spec, runs = json.loads(Path(sys.argv[1]).read_text()), Path(sys.argv[2])
    totals = {"prs": 0, "runs": 0, "first_hit": 0, "review_hit": 0, "stable": 0, "clean_verdict": 0}
    for row in spec["prs"]:
        folders = sorted(p for p in (runs / str(row["pr"])).glob("*") if (p / "out" / "review_doc.json").exists())
        if not folders:
            continue
        totals["prs"] += 1
        first, final, verdicts, counts = 0, 0, [], []
        for f in folders:
            draft = (json.loads((f / "draft_sealed.json").read_text()) if (f / "draft_sealed.json").exists() else {}).get("draft") or {}
            doc = json.loads((f / "out" / "review_doc.json").read_text())
            open_ = [x for x in doc.get("findings") or [] if x.get("status") != "withdrawn"]
            first += any(on_defect(x, row["defect"]) for x in draft.get("findings") or [])
            final += any(on_defect(x, row["defect"]) for x in open_)
            verdicts.append((doc.get("recommendation") or {}).get("verdict"))
            counts.append(f"{len(open_)} ({sum(1 for x in open_ if x['severity'] == 'blocker')} blockers)")
        n = len(folders)
        totals["runs"] += n
        totals["first_hit"] += first
        totals["review_hit"] += final
        totals["stable"] += len(set(verdicts)) == 1
        totals["clean_verdict"] += sum(1 for v in verdicts if v in ("no_blocking_findings", "approve"))
        print(f"PR {row['pr']} ({row['outcome']}): first pass hit {first}/{n} · review hit {final}/{n} · suggestions {', '.join(str(v) for v in verdicts)}"
              f"{'' if len(set(verdicts)) == 1 else ' (not stable)'} · findings {'; '.join(counts)}")
    if not totals["runs"]:
        sys.exit("no runs found under " + str(runs))
    share = lambda a, b: f"{a}/{b} ({round(100 * a / b)}%)"
    print("---")
    print(f"known defects found by the first pass alone: {share(totals['first_hit'], totals['runs'])} of runs")
    print(f"known defects found by the finished review:  {share(totals['review_hit'], totals['runs'])} of runs")
    print(f"PRs where every run gave the same suggestion: {share(totals['stable'], totals['prs'])}")
    print(f"runs on a PR with a known defect that ended at no blocking findings: {share(totals['clean_verdict'], totals['runs'])}")


if __name__ == "__main__":
    main()
