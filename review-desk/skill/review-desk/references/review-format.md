# Writing review.json

## The file

```
{
  "pr": 23558,
  "head_sha": "<bundle.head_sha>",
  "brief": {
    "what":   ["Up to three plain sentences: what this PR does and why."],
    "before": "One sentence: how it behaved before.",
    "after":  "One sentence: how it behaves now.",
    "flow":   ["3 to 6 short steps of the flow this PR touches, in order"],   // [] when there is no flow to draw
    "flow_changed": [2],                                                      // indexes of steps this PR adds or changes
    "risk": {
      "reversibility": "bundle.template.reversibility_class, or \"not stated\"",
      "recovery": "the recovery path the PR gives, in one sentence, or \"\"",
      "could_break": ["at most three things that break downstream if this is wrong"]
    }
  },
  "ticket_intent": "One or two sentences: what the ticket asks for. \"\" when there is no ticket.",
  "recommendation": {"verdict": "approve" | "ask" | "request_changes",
                     "reason": "One sentence the reviewer can read in five seconds."},
  "map": [
    {"group": "core", "note": "read closely", "files": [{"path": "…", "note": "what to look at here"}]},
    {"group": "plumbing", "note": "read quickly", "files": [{"path": "…", "note": "…"}]}
  ],
  "findings": [
    {"id": "f1", "severity": "should-fix", "path": "…", "line": 58,
     "comment": "The comment as the reviewer would post it.",
     "intent_check": "Why this stands: what the ticket or the PR's own notes say, and what you read to confirm it.",
     "duplicate_of": null}
  ],
  "checked": ["Up to five things you checked and found fine, one sentence each."],
  "since_last": null,
  "reply_drafts": []
}
```

## What finalize.py enforces

| Field | Limit |
|---|---|
| `brief.what` | 1-3 sentences, each 10-320 characters |
| `brief.before`, `brief.after` | 5-320 characters |
| `brief.flow` | empty, or 3-6 steps of 2-60 characters; `flow_changed` holds indexes into it |
| `brief.risk.could_break` | at most 3 items of 5-240 characters |
| `recommendation` | `verdict` is approve, ask or request_changes; `reason` 5-240 characters; a blocker forces request_changes; an open should-fix or question rules out approve; request_changes needs a blocker or should-fix. Findings with `duplicate_of` count too |
| `findings` | at most 7; `id` unique; `severity` one of blocker, should-fix, question, nit |
| `findings[].comment` | 1-600 characters (aim for under 300) |
| `findings[].intent_check` | 5-400 characters |
| `findings[].path` + `line` | a line of the new file that is in the diff (`bundle.files[].commentable`), or both `null` |
| `checked` | at most 5 items of 5-200 characters |

- A finding with `"path": null, "line": null` is a PR-level point (a missing piece, a design
  question, a file with no diff to anchor on). The page posts it in the review's summary instead of
  inline. Prefer a line whenever one fits.
- `map` groups are `core`, `plumbing`, `tests`, `mechanical`, `docs`, `infra`. List files in the
  order to read them. Files you leave out are added in their default group, so list only the ones
  worth a note or worth reordering.
- `duplicate_of` is `null` or `{"comment_id": <id of the existing comment that already says this>}`.
- A nit's comment gets the "Nit:" prefix added if you leave it off.
- `since_last` is only for a PR the reviewer already reviewed (`bundle.my_last_review` is set):
  `{"summary": ["what changed since their review, at most 5 sentences"],
    "my_comments": [{"comment_id": <id of one of the reviewer's own comments>, "state": "addressed" | "not_addressed" | "unclear", "note": "why"}]}`
  Every thread in the bundle with `"mine": true` must be covered.
- `reply_drafts` must hold one entry for every item in `bundle.needs_my_reply`:
  `{"comment_id": <that id>, "draft": "the reply, 1-800 characters"}`.
- Never write the snippet, verdict line, reading time, finding status or other reviewers' threads:
  the script fills those.

## How this reviewer wants it done

**Say what you would do.** The reviewer wants your suggestion first: `approve`, `ask` or
`request_changes`.
- `approve`: you would approve now. Nits and follow-up tickets do not stand in the way; this
  reviewer's normal outcome is "approved with small comments".
- `ask`: you need the author's answer before you can decide, or a should-fix needs a reply before
  merge. Posted as a comment-only review.
- `request_changes`: merging as is would cause a real problem.
The reason is one plain sentence: what tips it.

**The suggestion has to agree with the findings.** Every open finding counts, including one that
someone else already raised: a duplicate is not posted again, but the problem is still in the PR.
- With a `should-fix` or a `question` open, the suggestion is `ask`, never `approve`.
- If you believe a finding should not hold the merge, it is a `nit`. Lower it; do not approve over it.
- When the open point is a duplicate, say in the reason who raised it and that it is still open.

**On a re-review, review what changed.** When `bundle.my_last_review` is set, the reviewer has
already been through this PR. `since.patch` in the work directory (named in `bundle.since_patch`)
is what changed since their last review. Findings cover those changes, plus any of the reviewer's
own comments that are still not addressed. Do not raise again what was already there when they
reviewed, and do not bring back a finding they dropped (`prev/decisions/<pr>.json`, state "drop").
If they had approved, `recommendation` answers one question: does the approval still stand?
When `bundle.since_patch` is null the history was rewritten (a force-push), so there is no patch to
read: review the whole PR at its current head, and still report on each of the reviewer's earlier
comments in `since_last`.

**The brief is for someone who has not opened the PR.** Plain words, no file names in `what`,
`before` and `after`. Say what changes for the product or the caller. Three short sentences beat
one long one.

**Understand intent before judging.** Read the ticket, then the PR's own notes
(`bundle.template.what_changed` and `reviewer_should_notice`). A behaviour the ticket asks for is
never a finding, even if it looks restrictive or surprising. If the PR's notes already explain a
choice, do not raise it unless the explanation is wrong.

**Stay inside the PR's product.** A cancellation PR is judged as cancellation. Do not bring in
exchange, reissue or another product unless this diff changes it.

**Every finding must survive "are you sure?".** Before writing one, open the code around it, find
who calls it, and check how the same thing is handled elsewhere in the codebase. If the neighbouring
product (for example cancellation next to exchange) already solves this, compare against it:
either the PR should reuse it, or there is a reason it cannot, and you should know which. Drop
anything you could not confirm by reading code. Say what you read in `intent_check`. You confirm by
reading; do not install dependencies or run the test suite.

**Severity is conservative.**
- `blocker`: merging this causes wrong behaviour, lost data or a broken flow in production.
- `should-fix`: a real defect or gap, but not urgent.
- `nit`: small things: style, naming, a log level, a missing test case, minor duplication.
- `question`: you need the author's answer before you can judge. It is not a level; use it only
  when the answer could go either way.
Code behind a flag, in shadow mode, or on a path with no traffic yet moves down one step
(blocker to should-fix, should-fix to nit). When unsure between two, pick the lower.

**Look for what the bots miss.** Design: duplicated logic that already exists in a sibling module,
long chains of private functions that want a class, a new module where an existing one would do.
Efficiency: the same client or lookup fetched on every loop iteration, repeated GDS or database
calls. Observability: a failure path that no longer logs or emits what it did. Docs that drift from
the behaviour.

**Check every finding against the existing comments** (`bundle.threads`, `bundle.conversation`,
bots and people alike). If someone already raised the same point, keep the finding and set
`duplicate_of` to that comment's id. Do not reword a duplicate to make it look new.

**Comments are short and simple.** One or two sentences, three at most, in the reviewer's own
voice. Plain words, no preamble, no praise, no background the author already knows. Say what is
wrong and what you would do instead. A gap that should not block the PR is phrased as a request
for a follow-up ticket. The detail of how you confirmed it belongs in `intent_check`, not in the
comment.

**Fewer is better.** A normal PR gets zero to five findings. If the PR is fine, say so with an
empty list. Use `checked` to say what you looked at and found fine, so the reviewer knows what
the empty list covers.

**Reply drafts** answer the person directly and briefly: agree and say what happens next, or
disagree with the one fact that decides it. Check their claim against the code first. Do not ask
for code changes in a reply unless the reviewer already did.
