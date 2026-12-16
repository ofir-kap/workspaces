# Review Desk

A personal workspace for code review. It lists the pull requests that are waiting for you, has a
prepared review ready when you open one, and lets you post the review from the same page.

Each person runs their own copy. To build yours, follow [SETUP.md](SETUP.md).

## What it does

- **Board.** Three columns: waiting for you, reviewed and waiting on the author, approved. Merged or
  closed PRs collapse below. Cards carry the author and an area tag taken from the PR's Jira ticket.
- **Prepared review.** For each PR that needs you, a review is written in the background, in two
  passes: first from the code alone, by an agent that is given nothing else, then against the
  PR's description and everything other people wrote on it. You get what the PR does, a
  suggestion (request changes, ask questions, or no blocking findings), findings on exact lines
  with the evidence for each, risks the PR carries the same way existing code does, where the
  description and the code differ, the review's position on each comment others left, a reading
  map and risk. The summary line also says what the review did not cover.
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
Slack. `skill_test.py` and `collect_test.py` cover the reviewer's scripts. Every line of the main suite should read `PASS`; the files in `tests/checks/` print what they
observed for one feature each.

## What is yours to change

- **How reviews are written:** `skill/review-desk/references/first-pass.md` (what to check and how
  to rate it) and `second-pass.md` (the description and other people's comments). Before changing
  the wording, measure it: see `evalset/README.md`.
- **Team values:** `page/config.json` holds the repository, the Jira site and the list of bot
  accounts for the page. `skill/review-desk/config.json` holds the same kind of values for the
  reviewer: the main repository, trunk branch names, the names of the repository's rule files, which
  logins are bots, how paths are grouped and the headings of the PR template.
- **After changing the page:** publish it again to your own artifact. After changing the skill:
  upload it again. Setup describes both.

## Limits worth knowing

- **It works while its tab is open.** A closed tab or a sleeping laptop checks nothing and starts no
  reviews. It catches up within a minute of you coming back.
- **The page can only start a task that Claude created.** A task made by hand in the Claude UI cannot
  be started from a page, which is why setup has Claude create it.
- **Repositories are attached to the task by hand.** There is no way to do that step from setup.
- **The ticket is not read.** A review compares the code with the PR's description and comments.
  The reviewer task has no Jira access, so the ticket text plays no part. The page still shows the
  ticket's area tag.
- **A review reads; it does not run anything.** "No blocking findings" means the review found
  nothing that holds the PR, not that the change is safe.
- **The blind first pass is by instruction where it cannot be by construction.** The scripts keep
  the description off disk until the draft is sealed and record whether a separate agent wrote it,
  but an agent that ignored its instructions could still look the PR up.
- **Review runs do not appear in your Claude sidebar.** The chat link on the page is the way to them.
- **Proven on one account.** Everything here was built and used by one person. A second setup may
  hit something this guide does not cover.
- **One path is untested.** The skill describes two ways to reach the page's database, because the
  tool has two names across Claude versions. Only `ArtifactData` has been used in real runs.
