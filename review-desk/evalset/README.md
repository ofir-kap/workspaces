# Scored set: measure the review instructions before changing them

A change to the wording of `first-pass.md` or `second-pass.md` moves results in ways nobody can
predict by reading it. One trial on one PR says little: the same instructions give different
reviews on different runs. This folder holds the two scripts that turn "it seems better" into
numbers.

The idea: take past PRs where it is known what was wrong with them (they were reverted, or a fix
followed within days), review each one several times, and count how often the review found the
known problem from the code alone, what it suggested, and how often the suggestion changed between
runs.

## 1. Build the set (script, no AI)

```bash
python3 review-desk/evalset/build_set.py --repo <owner>/<name> --limit 30 --out evalset.json
```

It finds merged PRs whose title starts with "Revert" and names the PR being reverted, and for each
one records the reverted PR's number, its head commit, and the files it touched. A revert undoes the
whole PR, so "where the defect was" is known only to the file. Add better entries by hand: for a PR
that was hot-fixed, write the fix's file and line range in `defect`.

```json
{"pr": 123, "head_sha": "…", "outcome": "reverted", "by": 130,
 "defect": [{"path": "src/a/b.py", "from": 40, "to": 58}], "note": "why it was reverted, if known"}
```

The set names your organisation's PRs and files. Keep it out of any shared copy of this repository
(`evalset.json` and `runs/` are git-ignored here).

## 2. Run the reviews (AI, costs usage)

For each PR in the set, three times: run the skill's steps 1 to 7 with `--dir runs/<pr>/<n>`, at the
PR's recorded head, saving nothing to the store and posting nothing. Each run leaves
`draft_sealed.json` and `out/review_doc.json` in its folder. Thirty PRs at three runs is ninety
reviews; start with ten PRs.

## 3. Score (script, no AI)

```bash
python3 review-desk/evalset/score.py evalset.json runs/
```

For each PR it prints:

- **first pass hit**: in how many runs a finding of the code-only draft sits on a known defect
  (same file, within five lines of the recorded range; same file when no range is recorded);
- **review hit**: the same for the finished review;
- **suggestions**: what each run suggested, and whether they agree;
- **findings**: how many each run raised, and how many blockers.

And for the whole set: the share of known defects the first pass finds alone, the share the
finished review finds, the share of PRs where the three runs gave the same suggestion, and how
often a PR with a known defect ended at "no blocking findings".

Compare those four numbers before and after a wording change. A change that raises one PR's result
and lowers the set's is a change shaped around that PR.

## What the score does not tell you

A hit means a finding near the defect, not that the finding describes it correctly; read a sample.
A reverted PR was not always wrong in its code (some are reverted for timing). And a set of
reverted PRs measures recall on bad changes only: add a handful of PRs that were fine, and watch
how many findings they draw.
