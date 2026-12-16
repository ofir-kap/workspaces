# Review Desk

A personal workspace for code review. It lists the pull requests that are waiting for you, has a
prepared review ready when you open one, and lets you post the review from the same page.

Each person runs their own copy. To build yours, follow [SETUP.md](SETUP.md).

## What it does

- **Board.** Three columns: waiting for you, reviewed and waiting on the author, approved. Merged or
  closed PRs collapse below. Cards carry the author and an area tag taken from the PR's Jira ticket.
- **Prepared review.** For each PR that needs you, a review is written in the background, in two
  passes: first from the code alone, then against the PR's description and every open comment.
  You get what the PR does, a suggestion (approve, ask questions, request changes), findings on
  exact lines with the evidence for each, where the description and the code differ, the review's
  position on each comment others left, a reading map and risk.
- **Your decisions.** Keep, drop or edit each finding, choose a verdict, preview exactly what will be
  posted, then post. Nothing reaches GitHub without that preview and your click.
- **Chat.** Each review links to the Claude session that wrote it, so you can question it there.
  A finding it withdraws, rewords or adds shows up on the page.
- **Slack.** After a review is posted, the author gets a fixed-wording DM with the PR link.

## How it is built

| Part | Where | What it is |
|---|---|---|
| The page | `page/` | A Claude artifact: plain HTML and JavaScript, no build step. It reads GitHub, Jira and Slack through the connectors of whoever opens it, and keeps reviews and decisions in its own database. |
| The reviewer | `skill/review-desk/` | A Claude skill. Scripts collect the PR and check the result; Claude writes only the review itself. |
| The reviewer task | created at setup | A Claude Code scheduled task with no schedule. The page starts it once per PR that needs a review, and it runs the skill. |

AI runs only when a review is written. The page's own checks are plain code: one light GitHub call
a minute for new review requests, and a full refresh every five minutes. A review run cost roughly
$0.60 to $1.80 of the owner's Claude usage when it was a single pass; the two-pass review reads more
and has not been measured yet. A duplicate request for the same commit stops at the start for about $0.17.

The data the page and the reviewer exchange is described in
[`skill/review-desk/references/store.md`](skill/review-desk/references/store.md).

## Layout

Paths below are inside this folder, `review-desk/`.

```
page/                  the page; index.html is the page body (see SETUP.md for publishing it as a full document)
skill/review-desk/     the reviewer skill: SKILL.md, references/, scripts/
setup/                 what setup needs: the page's permissions and the task's instructions
tests/                 browser tests against a stand-in for Claude's page runtime
archive/               retired pieces, kept for reference
```

## Tests

```bash
sh review-desk/tests/run.sh
```

Run it from the repository root, or from anywhere: the script finds its own files. It needs Node
with Playwright and python3. The tests use made-up PRs and never touch GitHub, Jira or
Slack. Every line of the main suite should read `PASS`; the files in `tests/checks/` print what they
observed for one feature each.

## What is yours to change

- **How reviews are written:** `skill/review-desk/references/review-format.md`. The preferences in it
  came from one reviewer's past reviews; edit them to your taste.
- **Team values:** `page/config.json` holds the repository, the Jira site and the list of bot accounts.
  The skill also names `wenrixai/wenrix` as the main repository (in `SKILL.md` and as the default of
  `--main-repo` in `scripts/collect.py`); change both for a different one.
- **After changing the page:** publish it again to your own artifact. After changing the skill:
  upload it again. Setup describes both.

## Limits worth knowing

- **It works while its tab is open.** A closed tab or a sleeping laptop checks nothing and starts no
  reviews. It catches up within a minute of you coming back.
- **The page can only start a task that Claude created.** A task made by hand in the Claude UI cannot
  be started from a page, which is why setup has Claude create it.
- **Repositories are attached to the task by hand.** There is no way to do that step from setup.
- **Reviews judge intent from the PR description.** The reviewer task has no Jira access, so the
  ticket text is not read during a review. The page still shows the ticket's area tag.
- **Review runs do not appear in your Claude sidebar.** The chat link on the page is the way to them.
- **Proven on one account.** Everything here was built and used by one person. A second setup may
  hit something this guide does not cover.
- **One path is untested.** The skill describes two ways to reach the page's database, because the
  tool has two names across Claude versions. Only `ArtifactData` has been used in real runs.
