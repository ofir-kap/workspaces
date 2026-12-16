# Setting up your own Review Desk

Do this in a Claude Code cloud session with this repository attached. Most steps are Claude's; the
ones marked **You** need a person.

Ask Claude: *"Set up Review Desk for me, following review-desk/SETUP.md."*

Every path in this guide is relative to the `review-desk/` folder of the repository.

## What Claude needs from you first

- Your GitHub login.
- The repositories whose PRs you review. The main one goes in `page/config.json` as `repo`; the full
  list becomes `reviewRepos`.
- Your claude.ai connectors for GitHub, Atlassian (Jira) and Slack must be connected. **You** check
  this in claude.ai Settings, under Connectors.

## Steps

1. **Publish the page.** Publish the files in `page/` as a new, private artifact titled
   "Review Desk": `index.html` is the page, every other file in `page/` is published beside it at its
   own name. Declare the capabilities in `setup/capabilities.json` exactly. `index.html` holds the page body
   only: if your publishing tool asks for a complete HTML document, put it inside
   `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>`
   and `</body></html>` first, as `tests/run.sh` does for the test copy. Keep the artifact's
   address: it is the *store URL* below.

2. **Write your settings.** In the page's database, set the document `config/app` to:

   ```json
   { "me": "<your GitHub login>", "repo": "<owner>/<main repository>",
     "reviewRepos": ["<owner>/<repository>", "..."], "jiraSite": "<your Jira site>",
     "triggerId": "" }
   ```

   `triggerId` is filled in at step 4.

3. **Upload the skill. You.** First set `skill/review-desk/config.json` for your organisation: the
   main repository, trunk branch names, the names of your repository's rule files, which logins
   are bots and how paths are grouped. Then zip the folder `skill/review-desk` so that the archive contains
   `review-desk/SKILL.md`, name the file `review-desk.skill`, and upload it as a personal skill in
   claude.ai. Claude can build the file for you:

   ```bash
   (cd skill && zip -qr ../review-desk.skill review-desk -x "*.pyc" -x "*__pycache__*")
   ```

4. **Create the reviewer task.** Claude creates a scheduled task named "Review Desk reviewer" with
   no schedule, using the text of `setup/task-prompt.md` as its instructions, with `{{STORE_URL}}`
   and `{{GITHUB_LOGIN}}` filled in. It has to be created by Claude, not by hand: a page can only
   start a task that an agent created. Then write the task's id into `config/app` as `triggerId`.

5. **Attach the repositories. You.** Open the task at `https://claude.ai/code/routines/<task id>`,
   choose **Edit**, and add every repository from `reviewRepos`. Without this the reviewer cannot
   read the code.

6. **Open the page. You.** Allow GitHub, Atlassian, Slack and Claude Code Remote when the page asks.

7. **Check it.** On a PR that is waiting for you, press **Run now**. Within about two minutes the
   card should show a suggestion, and the PR page should show the review and a
   **Chat with the reviewer** link. If the card says the review failed, the message on it says why.

## Slack

The first time you post a review of someone's PR, the preview asks who that author is on Slack.
Pick the person once and the page remembers. Nothing is sent to anyone you have not picked.

## Updating later

- **Page:** publish the changed files in `page/` to the same artifact.
- **Skill:** rebuild `review-desk.skill` and upload it again.
- **Task instructions:** Claude updates the task from `setup/task-prompt.md`.

## If something does not work

- **"No reviewer task is set for this page yet":** `triggerId` is missing from `config/app`.
- **The review fails with "is not attached to the reviewer task":** step 5 was skipped for that
  repository.
- **"Waiting for a PR number" and nothing else:** the task ran without the skill. Check that the
  skill is uploaded and enabled.
- **The page asks to allow a connector again:** a new version of the page declared a new permission.
  Allow it once.
