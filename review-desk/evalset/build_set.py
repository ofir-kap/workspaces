#!/usr/bin/env python3
"""Build a set of past PRs with a known outcome: ones that were later reverted. No AI.

Usage:  build_set.py --repo <owner>/<name> [--limit 30] [--out evalset.json]
Needs the `gh` command, signed in with read access to the repository. Uses REST only.
"""
import argparse
import json
import re
import subprocess
import sys

NAMED = re.compile(r"(?:#|/pull/)(\d+)")


def gh(*args: str) -> object:
    r = subprocess.run(["gh", "api", *args], capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"gh api {' '.join(args)} failed: {r.stderr.strip()[:300]}")
    return json.loads(r.stdout)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--limit", type=int, default=30)
    ap.add_argument("--out", default="evalset.json")
    a = ap.parse_args()
    found, page = [], 1
    while len(found) < a.limit and page <= 5:
        hits = gh("-X", "GET", "search/issues", "-f", f"q=repo:{a.repo} is:pr is:merged in:title Revert", "-f", "sort=created", "-f", "order=desc",
                  "-f", "per_page=50", "-f", f"page={page}")
        for it in hits.get("items", []):
            if not it["title"].lower().startswith("revert"):
                continue
            named = [int(n) for n in NAMED.findall(it["title"] + "\n" + (it.get("body") or "")) if int(n) != it["number"]]
            if not named:
                continue
            original = gh(f"repos/{a.repo}/pulls/{named[0]}")
            if not original.get("merged_at"):
                continue
            files = gh(f"repos/{a.repo}/pulls/{named[0]}/files?per_page=100")
            found.append({"pr": named[0], "head_sha": original["head"]["sha"], "outcome": "reverted", "by": it["number"],
                          "merged_at": original["merged_at"], "reverted_at": it.get("closed_at"),
                          "size": {"additions": original["additions"], "deletions": original["deletions"], "files": original["changed_files"]},
                          "defect": [{"path": f["filename"]} for f in files if f["status"] != "removed"][:40], "note": ""})
            if len(found) >= a.limit:
                break
        if len(hits.get("items", [])) < 50:
            break
        page += 1
    seen, unique = set(), []
    for row in found:
        if row["pr"] not in seen:
            seen.add(row["pr"])
            unique.append(row)
    json.dump({"repo": a.repo, "prs": unique}, open(a.out, "w"), indent=1)
    print(json.dumps({"repo": a.repo, "prs": len(unique), "out": a.out}))


if __name__ == "__main__":
    main()
