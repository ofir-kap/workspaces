# Workspaces

Personal workspaces built on Claude, one folder each. A workspace is a page you keep open in a
browser tab, plus whatever runs behind it. Everyone runs their own copy: the folders here hold the
source and a setup guide, never one person's data.

## Workspaces

| Folder | What it is |
|---|---|
| [`review-desk/`](review-desk/) | A code reviewer's desk: the PRs waiting for you, a prepared review for each, and posting from the same page. |
| [`manager-workspace/`](manager-workspace/) | A team manager's desk: notes per person, 1:1 prep from Slack, the current sprint on a timeline, and planning the next one. |

## Building one for yourself

Open the workspace's folder and follow its `SETUP.md`. Setup is done in a Claude Code cloud session
with this repository attached, by asking Claude to follow that guide.

## How each folder is laid out

Every workspace keeps the same shape, so the next one is easy to find your way around:

```
<workspace>/
  README.md     what it does, how it is built, what it costs, its limits
  SETUP.md      how to build your own copy, written so Claude can follow it
  page/         the page itself; index.html is the page body, the other files are published beside it
  setup/        what setup needs, such as the page's permissions and any task instructions
  skill/        a Claude skill, when the workspace has work that runs in the background
  tests/        browser tests that run without touching real services
  archive/      retired pieces, kept for reference
```

Not every workspace needs every folder. `README.md`, `SETUP.md` and `page/` are always there.

## Adding a workspace

- Give it its own folder, named after the workspace, with the layout above.
- Take personal values out before committing: logins, emails, account and channel ids, page
  addresses, task ids. Put them in `SETUP.md` as things setup asks for or writes.
- Leave out lists of people. A page can look a person up when it needs to.
- Add a row to the table above.
