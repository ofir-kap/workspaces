# Setting up your own Manager Workspace

Do this in a Claude Code session with this repository attached. Most steps are Claude's; the ones
marked **You** need a person.

Ask Claude: *"Set up the Manager Workspace for my team, following manager-workspace/SETUP.md."*

Every path in this guide is relative to the `manager-workspace/` folder of the repository.

## What Claude needs from you first

- Your team's name, shown at the top of the page.
- The people on your team, and for each one whether they take part in sprint planning and whether
  you have a 1:1 Slack channel with them.
- The Jira board your sprints run on.
- The Slack channel where finalized sprint plans are posted.
- The shared Days Off calendar and, if you have one, the on-call calendar.
- Your claude.ai connectors for Atlassian (Jira), Google Calendar, Slack and Google Drive must be
  connected. **You** check this in claude.ai Settings, under Connectors.

## Steps

1. **Fill in `page/config.json`.** Work on a copy outside the repository: these values are
   personal and must not be committed. Claude looks up what it can and asks for the rest.

   | Field | What goes there |
   |---|---|
   | `team` | The team's name. |
   | `people[]` | One entry per person. `id`: a short lowercase key. `name`: full name. `short`: the name on tabs. `role`, `cadence`: free text shown under the name. `email`: work email, used to match Days Off events. |
   | `people[].jiraAccountId` | Their Jira account id. Needed for anyone whose tickets appear on People or in sprints. |
   | `people[].slackId` | Their Slack user id. Used to show names in 1:1 prep. |
   | `people[].oneOnOneChannel` | The Slack channel id of your 1:1 channel with them. Leave it out for people without one; they get no 1:1 prep. |
   | The `self: true` entry | You. Keep exactly one; `name` may end in " (me)". |
   | `sprint.people` | The `id`s that appear on Current sprint and Sprint plan, you included if you take tickets. |
   | `sprint.boardId` | The Jira board id (the number in the board's URL). |
   | `sprint.daysOffCalendarId` | The Days Off calendar's id. |
   | `sprint.onCallCalendarId` | The on-call calendar's id, or `""` for none. |
   | `sprint.planningChannel` | The Slack channel id for finalized plans. |
   | `jiraSite` | Your Jira site, such as `wenrix.atlassian.net`. |

2. **Publish the page.** Publish as a new, private artifact titled "<team> Workspace": `index.html`
   is the page, and every other file in `page/` (the filled-in `config.json` instead of the blank
   one) is published beside it at its own name. Declare the capabilities in
   `setup/capabilities.json` exactly.

3. **Open the page. You.** Allow Atlassian, Google Calendar, Slack and Google Drive when the page
   asks.

4. **Check it.**
   - People shows a tab per person, with their open tickets.
   - Current sprint shows the running sprint and its timeline, with days off greyed out.
   - Sprint plan shows the next sprint's dates.
   - On a person with a 1:1 channel, **Prepare 1:1** reads the channel. Do not post anything while
     checking.

## Updating later

- **Page:** publish the changed files in `page/` to the same artifact, keeping your own
  `config.json`.
- **Team changes:** edit your `config.json` and publish just that file. Removing a person from
  `people` and `sprint.people` removes them from every page.

## If something does not work

- **Current sprint or Sprint plan stays on "Loading":** check `sprint.boardId`, and that the
  Atlassian connector is allowed on the page.
- **Someone's days off are missing:** their `email` must match the organizer of their Days Off event.
  A timed event that ends early in the morning does not cover that day.
- **No Prepare 1:1 button for someone:** they have no `oneOnOneChannel`.
- **The page asks to allow a connector again:** a new version of the page declared a new permission.
  Allow it once.
