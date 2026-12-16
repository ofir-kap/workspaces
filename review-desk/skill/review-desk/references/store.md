# Review Desk store

The Review Desk page keeps a small document store. The reviewer run writes to it; the page reads it
live and writes the reviewer's own decisions. Statuses (requested, approved, merged, CI, who reviewed)
are never stored: the page reads those from GitHub.

## Who writes what

| Path | Written by | Holds |
|---|---|---|
| `reviews/<pr>` | run (output of `finalize.py`) | the prepared review for the PR's current head |
| `runs/<pr>` | run | `{pr, kind, status: "running"|"done"|"failed", head_sha, started_at, session?, finished_at?, error?}` |
| `decisions/<pr>` | page | what the reviewer kept, dropped, edited and posted |
| `prs/<pr>` | page | page-side state: `{acked?: true, seen?: {...}, last_started?: {kind, at}}` |
| `config/app` | Claude, by hand | `{triggerId, repo, me}` |

`<pr>` is the PR's store id: its number for `wenrixai/wenrix` (`23558`), and `<owner>~<name>~<number>` for a PR in any other repository (`wenrixai~accounts~8017`).

## `reviews/<pr>` (stored document)

```
{
  "pr": 23558, "repo": "wenrixai/wenrix", "url": "https://github.com/…/pull/23558",
  "head_sha": "…", "kind": "review" | "rereview",
  "status": "ready", "finished_at": "2026-11-30T12:00:00Z", "skill_version": "1",
  "title": "…", "author": "login", "jira": ["RND-123"], "stacked_on": null | "branch",
  "size": {"additions": 0, "deletions": 0, "files": 0},
  "requested_from_me_at": "…" | null,
  "recommendation": {"verdict": "approve" | "ask" | "request_changes", "reason": "one sentence"},
  "verdict_line": "Safe to approve · 2 nits",      // computed from the findings, never written by hand
  "read_minutes": 12,                               // computed
  "brief": {
    "what": ["sentence", "sentence", "sentence"],   // 1-3 plain sentences
    "before": "…", "after": "…",                    // one sentence each
    "flow": ["step", "step", "step"],               // 0 or 3-6 short steps, in order
    "flow_changed": [1, 2],                         // indexes of steps this PR adds or changes
    "risk": {"reversibility": "…", "recovery": "…", "could_break": ["…"]}
  },
  "ticket": null | {"key": "RND-123", "summary": "…", "intent": "one or two sentences"},
  "map": [ {"group": "core"|"plumbing"|"tests"|"mechanical"|"docs"|"infra", "note": "read closely",
            "files": [{"path": "…", "additions": 0, "deletions": 0, "note": "…"}]} ],
  "findings": [ {
      "id": "f1", "n": 1, "severity": "blocker"|"should-fix"|"nit"|"question",
      "path": "…", "line": 58, "side": "RIGHT",   // path and line are both null for a PR-level point ("general": true),
      "general": false,                            // which the page posts inside the review summary, not inline
      "snippet": [{"n": 56, "text": "…", "hit": false}, {"n": 58, "text": "…", "hit": true}],
      "comment": "the draft comment, 1-600 characters",
      "evidence": "what the reviewer read that shows it, with file and line",
      "origin": "code" | "description" | "comment" | "second pass" | "chat",
      "duplicate_of": null | {"by": "coderabbitai[bot]", "bot": true, "url": "…", "excerpt": "…"},
      "default": "keep" | "drop",                   // "drop" when duplicate_of is set
      "status": "active" | "withdrawn" | "reworded", "previous_comment": "…"?   // set by Discuss answers
  } ],
  "checked": ["what the run looked at and found fine, up to 5 sentences"],
  "others": [ {"by": "…", "bot": true, "path": "…", "line": 10, "excerpt": "…", "url": "…", "replies": 2} ],
  "since_last": null | {
      "last_review": {"state": "COMMENTED", "at": "…", "commit": "…"},
      "summary": ["what changed since then"],
      "my_comments": [{"url": "…", "excerpt": "…", "state": "addressed"|"not_addressed"|"unclear", "note": "…"}]
  },
  "reply_drafts": [ {"id": "r123", "comment_id": 123, "where": "thread"|"conversation", "path": "…"?, "line": 10?,
                     "url": "…", "from": "login", "excerpt": "what they wrote", "draft": "…"} ]
}
```

## `decisions/<pr>` (page)

```
{ "head_sha": "…",
  "findings": {"f1": {"state": "keep"|"drop", "text": "edited comment"?}},
  "verdict": null | "APPROVE"|"COMMENT"|"REQUEST_CHANGES", "summary": "",
  "posted": null | {"event": "APPROVE", "at": "…", "head_sha": "…", "comments": 3, "review_url": "…"},
  "replies": {"r123": {"text": "edited draft"?, "posted_at": "…"?}} }
```

## The two passes in the stored review

A review written by skill version 10 or later also carries what each pass produced:

- `first_read`: `{sealed_at, reading[], changes[{what, path}], traced[], findings[{id, severity, path, line, comment,
  outcome: "kept"|"revised"|"dropped", finding, why, confirmed_in}]}`. The draft written from the code alone, sealed
  before the description was opened, and what the second pass did with each of its findings.
- `description`: `{empty, summary, checks[{kind: "wrong"|"missing"|"unverified", claim, actual, where, certainty, finding}]}`.
  Where the PR's description and the code differ.
- `others[]` gains `resolved`, `outdated`, and for every open thread `stance` ("agree"|"disagree"|"fixed"|"unsure"),
  `note` and `finding`: the review's position on each comment someone else left.
- `brief.scenario`: `{case, before, after}`, one concrete example.

Older reviews have none of these, and the page shows them without the matching sections.

## The review's session

`session` on `runs/<pr>` and `reviews/<pr>` is the id of the Claude session that prepared the
review (`session_...`). The page links to `https://claude.ai/code/<session>` so the reviewer can
talk to that session. A change agreed there is saved by the session to `reviews/<pr>` (`answer.py`).

## Starting a run

The page and the Gmail listener start the same task with one line of text:

```
kind=review pr=23558          a review was requested
kind=refresh pr=23558         new commits on a PR whose review is still owed, or "Re-review" on the page
kind=reply pr=23558           someone answered or tagged the reviewer
```

A PR in another repository adds `repo=<owner>/<name>` to the line.
A button the reviewer presses adds `force=1`: review even though this commit already has one.
Without it, a run for a commit that already has a saved review, or one in progress, stops at the
start (`guard.py`).
