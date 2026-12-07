# DeepFlow

A team manager's workspace: notes and to-dos per person, 1:1 prep from Slack, the current sprint on
a timeline, and planning the next sprint. Named after the team it was built for; the name on the
page comes from `config.json`.

Each manager runs their own copy. To build yours, follow [SETUP.md](SETUP.md).

## What it does

- **My board.** Your own notes and to-dos, plus anything tagged to you from a person's tab. Deleting
  a shared card removes it everywhere; Undo (or Cmd+Z) brings it back.
- **People.** A tab per person: their open Jira tickets with a clock against the estimate, notes,
  and upcoming meetings. Typing `@name` in a note shares it with that person's tab.
- **1:1 prep.** For people with a 1:1 Slack channel: reads the channel since the last summary
  (written by anyone), lists the previous action items with a **Keep** button that copies one to the
  new to-dos, and posts the new summary to the channel after a preview.
- **Current sprint.** The running Jira sprint on a day-by-day timeline per person, with days off
  from a shared Days Off calendar, on-call days from an on-call calendar, and late starts and
  overruns marked.
- **Sprint plan.** Paste Jira keys or links into a bucket, drag tickets onto people's rows for the
  next sprint, then **Finalize**: after a preview it adds the tickets to the Jira sprint and posts the
  plan (with time off and on-call) to a Slack channel. The plan only moves to the following sprint
  after Finalize, or after **Skip to next sprint**, which changes nothing in Jira or Slack.
- **Docs.** Saved links with their titles.

## How it is built

| Part | Where | What it is |
|---|---|---|
| The page | `page/` | A Claude artifact: plain HTML and JavaScript, no build step. It reads Jira, Google Calendar, Slack and Google Drive through the connectors of whoever opens it. |
| Settings | `page/config.json` | The team: people, their Jira and Slack ids, 1:1 channels, calendars, Jira board, planning channel. Written at setup, never committed with real values. |
| Saved data | the page's database | Notes, to-dos, 1:1 prep and sprint plans, under `data/users/<you>`: private to the person who opens the page. |

There is no AI and no background task. Everything runs while the page is open: Jira is refreshed
every 5 minutes, the calendar every hour, and days off every 2 hours, using plain connector calls.

## Layout

Paths below are inside this folder, `deepflow/`.

```
page/      the page; index.html is the page body, the other files are published beside it
setup/     the page's permissions
```

Script order matters: `index.html` loads `people.js`, `sprint.js`, `prep.js`, `board.js`, `docs.js`,
`plan.js` and `core.js` last.

## What is yours to change

- **Your team:** `page/config.json`. Setup fills it in; see [SETUP.md](SETUP.md) for each field.
- **Working days and hours:** `workDays` (0 is Sunday), `sprint.workdayStartHour`,
  `sprint.workdayHours` and `clock.hoursPerDay`.
- **Jira statuses:** `statusOrder`, `clock.notStartedStatuses` and `clock.stopStatuses` must match
  your board's status names.
- **Jira sprint field:** the page reads sprints from `customfield_10020`, the Wenrix site's sprint
  field. A different Jira site may use another id (`core.js`, `plan.js`).
- **After changing the page:** publish it again to your own artifact (see SETUP.md).

## Limits worth knowing

- **It works while its tab is open.** Nothing refreshes or posts in the background.
- **Days off come from one shared calendar,** matched to people by the event organizer's email.
  All-day events count as full days. Timed events count by how much of the working day they cover,
  so an event ending at 07:00 does not mark that day off. Any day can be changed by hand.
- **On-call days** are matched by event titles that start with the person's full name (Opsgenie's
  "<Name> is on call" format).
- **Docs titles for Confluence links do not load.** The Atlassian connector removed
  `searchConfluenceUsingCql`; other links are not affected.
- **No automated tests.** It was tested by hand against stand-in data during development.
- **Proven on one account.** A second setup may hit something this guide does not cover.
