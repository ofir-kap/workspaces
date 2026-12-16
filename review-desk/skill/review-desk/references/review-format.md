# Writing the review

A review is written in two passes, in this order. The order is enforced: the description and the
comments are not on disk until the first-pass draft is sealed.

1. **First pass, code only.** You read the diff and the code around it, and nothing that says what
   the PR is meant to do. You write `draft.json`.
2. **Second pass.** You read the PR's description and every open comment, and compare them with
   what you found. You write `review.json`.

The reason for the order: a description read first becomes the frame the code is judged in, and its
claims get believed instead of checked. Read second, it is a list of claims to test.

## How to review

**There is no expected outcome.** Do not aim for an approval, a number of findings or a tone. Most
PRs having been approved before says nothing about this one. Report what the code shows.

**Be complete.** Report every problem you can show from the code, large or small. Small ones are
nits; they are still reported. Never drop a finding because there are already several, because the
author will probably disagree, or because someone else may have seen it.

**Show it or do not say it.** Every finding names what you read that shows it, with file and line,
in `evidence`. If you believe something is wrong but could not confirm it by reading, make it a
`question` and say exactly what you could not confirm. You confirm by reading; do not install
dependencies or run the test suite.

**Say exactly what happens.** "Returns an internal error to the caller" and "returns no options"
are different outcomes; never blur them. Name the error, the value, the caller.

### What to check, every time

Go through all of these for the changed code. `traced` in the draft and `checked` in the review say
which you did, so an empty findings list can be trusted.

1. **Callers.** For each changed function, signature, default or return value: who calls it, and
   does every caller still get what it expects?
2. **Stored and shared values.** For each enum member, model field, event field, cache key, column
   or config key that is added, renamed, removed or given a new meaning: find every place it is
   written and every place it is read back, including other products and services that read it by
   name. Follow the data past the edge of the PR's own product when the data goes there.
3. **Going back.** If this is deployed, runs, and is then reverted: can the previous build still read
   what this build wrote (database rows, cached values, queued messages, saved enums)? Answer from
   the code, not from what the PR says about itself.
4. **Missing and partial input.** For each new input or lookup: what happens with `None`, an empty
   list, a missing date or market, an item that is skipped by a filter, duplicates, a different
   order? For every filter, `next(...)`, `[0]`, `min`, `max` or `first_*` helper that is added or
   changed, write down what it returns when the first element is left out by the filter.
5. **Failure paths.** For each new or changed way to fail: what does the caller receive, what is
   logged or emitted, and could someone find the cause from that alone? A failure that used to be
   handled and now raises is a behaviour change.
6. **Flags and rollout.** What changes with the flag off? Anything that takes effect outside the
   flag the PR introduces is live for existing customers on merge and is judged as live code.
7. **Tests.** Does a test exercise the new decision itself, with real inputs, or only a mocked
   property? Which of the cases in 4 and 5 have no test?
8. **Design.** Logic that already exists in a sibling module, a parameter that repeats what another
   argument already carries, long positional parameter lists, a field placed on a base class that
   only one subclass uses, a new module where an existing one would do. These are findings too,
   usually nits.
9. **Efficiency and observability.** The same lookup or client call repeated in a loop, repeated GDS
   or database calls, a path that no longer logs or emits what it did.
10. **Docs.** Documentation and comments in the diff that no longer match the behaviour.

### Severity

Rate each finding by what happens if it is merged as it is. Nothing else moves the level.

- `blocker`: wrong behaviour, lost or unreadable data, a broken flow, or something that cannot be
  undone, in production.
- `should-fix`: a real defect or gap: a reachable case with a wrong result, an unhandled missing
  value, a behaviour change outside the PR's stated scope or flag, a false claim in the description
  that someone will rely on.
- `nit`: style, naming, a log level, minor duplication, a design preference, a missing test for a
  case that does work.
- `question`: you could not confirm it from the code and the answer could go either way.

Code behind a flag is rated by what happens when the flag is on; say in the comment that it is
behind the flag, and set `live_on_merge` to false. Harm that appears only after a revert or a
rollback is rated the same way as any other: a build that can no longer read what was stored is
wrong behaviour in production. Do not lower a level because the author explained it, because it is
unlikely to be noticed, or because you are unsure: if you are unsure, it is a `question`.

The second pass may raise or lower a draft finding when the code supports it: mark it `revised` and
say why. A draft `question` that the description or a comment answers becomes the level the answer
gives it. It is never lowered because of what the description says about itself.

### The suggestion

You do not choose the suggestion. `finalize.py` works it out from the open findings:

- `request_changes`: there is a blocker, or a should-fix that is live on merge.
- `ask`: there is any other should-fix, or a question.
- `approve`: none of those is open. Open nits do not prevent it.

So every blocker and should-fix says whether it is **live on merge** (`live_on_merge`): `true` when
it takes effect as soon as the PR merges with every flag it adds left off, `false` when it can only
happen once a flag is turned on. A finding someone else already raised is not posted again, but the
problem is still in the PR and still counts.

You write only `recommendation.reason`: one plain sentence naming the finding that decides it. If
the suggestion looks wrong to you, a finding is rated wrong: fix the finding.

### Second pass: the description

The description is the author's account. Treat every statement in it as a claim.

- **Compare it with your draft, both ways.** Where it says something your draft did not expect,
  go back to the code: either you misread the code, or the description is wrong.
- **If you misread the code,** fix or drop the draft finding, and say in `draft_resolution` where
  the code shows it. A draft finding is dropped only when the code shows it was wrong. The
  description saying "this is intended" or "this is safe" is not a reason: an explanation does not
  make a problem go away, and a risk the author accepts is still the reviewer's to accept or not.
- **If the description is wrong,** list it in `description_check`. When you are certain the code
  and the description differ, it must also be a finding. A wrong statement about reversibility,
  about what is behind a flag, or about what is unchanged is at least a `should-fix`, because
  reviewers and on-call rely on it.
- **If the code does something the description does not mention,** list it in `description_check`
  with kind `missing`. Raise it as a finding when a reviewer would want to know.
- Behaviour the description states as the goal is not a defect by itself. Its side effects are.

### Second pass: other people's comments

Read every open thread, from bots and people alike. A thread marked outdated (the lines under it
changed) still needs a position: the problem is usually either fixed or still there. For each one decide, by reading the code at the
PR's current head, whether it is right:

- `agree`: the comment is right and the problem is still there. Add it as a finding with
  `duplicate_of` set to that comment, at the severity you would give it, even though it will not be
  posted twice.
- `disagree`: the comment is wrong or the suggested fix is. Say what you read that shows it.
- `fixed`: it was right and the current code no longer has the problem.
- `unsure`: you could not tell. Say what you would need.

Do not fold someone else's point into a different finding of yours: if it is a separate problem it
gets its own entry. A point you missed in the first pass and now agree with is exactly what this
step is for.

### On a re-review

When `code.json` has `"kind": "rereview"`, the reviewer has been through this PR before, and
`since.patch` in the work directory is what changed since. The first pass covers those changes with
the same checklist. In the second pass, also report on each of the reviewer's own earlier comments
in `since_last`. Do not bring back a finding the reviewer dropped (`prev/decisions/<pr>.json`, state
"drop") unless the code changed under it. When `since_patch` is null the history was rewritten, so
review the whole PR at its current head.

### Wording

**The brief is for someone who has not opened the PR.** Plain words, no file names in `what`,
`before` and `after`. Say what changes for the product or the caller. Add a `scenario`: one concrete
case, with what happened before and what happens now.

**Comments are short.** One to three sentences, in the reviewer's own voice: what is wrong, and what
you would do instead. No preamble, no praise. How you confirmed it goes in `evidence`.

**Reply drafts** answer the person directly and briefly: agree and say what happens next, or
disagree with the one fact that decides it. Check their claim against the code first.

## draft.json (first pass)

```
{
  "pr": 23558,
  "head_sha": "<code.json head_sha>",
  "reading": ["2 to 8 plain sentences: what this change does, as the code shows it."],
  "changes": [
    {"what": "One behaviour change you found, in a sentence.", "path": "the file it is in, or null"}
  ],
  "traced": ["What you followed outside the diff and what you found, naming the file: 'callers of X in a/b.py: both pass …'"],
  "findings": [
    {"id": "d1", "severity": "should-fix", "live_on_merge": true, "path": "…", "line": 58,
     "comment": "The comment as the reviewer would post it.",
     "evidence": "What you read that shows it, with file and line."}
  ]
}
```

- `changes` lists every behaviour change, 1 to 30, including ones you find no fault with. The
  second pass compares the description against this list.
- `traced` has 1 to 20 entries of 10-400 characters, each naming a file. It is the record that the
  checklist was done.
- `reading`: 1 to 8 sentences of 10-400 characters. `changes[].what`: 5-300 characters.
- A blocker or should-fix carries `live_on_merge`, true or false.
- `findings`: at most 25. `path` + `line` is a line of the new file that is in the diff
  (`code.json` `files[].commentable`), or both `null` for a point about the PR as a whole.

## review.json (second pass)

```
{
  "pr": 23558,
  "head_sha": "<bundle.head_sha>",
  "brief": {
    "what":   ["Up to three plain sentences: what this PR does and why."],
    "before": "One sentence: how it behaved before.",
    "after":  "One sentence: how it behaves now.",
    "scenario": {"case": "One concrete case.", "before": "What happened.", "after": "What happens now."},
    "flow":   ["3 to 6 short steps of the flow this PR touches, in order"],
    "flow_changed": [2],
    "risk": {
      "reversibility": "Your own answer from the code: what breaks, if anything, when this is reverted after it ran.",
      "recovery": "How to recover, in one sentence, or \"\"",
      "could_break": ["at most five things that break downstream if this is wrong"]
    }
  },
  "recommendation": {"reason": "One sentence naming the finding that decides the suggestion."},
  "map": [
    {"group": "core", "note": "read closely", "files": [{"path": "…", "note": "what to look at here"}]}
  ],
  "findings": [
    {"id": "f1", "severity": "should-fix", "live_on_merge": true, "path": "…", "line": 58,
     "comment": "…", "evidence": "…", "duplicate_of": null}
  ],
  "draft_resolution": [
    {"draft": "d1", "outcome": "kept" | "revised" | "dropped", "finding": "f1" | null,
     "why": "What the second pass changed, or why it was wrong.", "confirmed_in": "file:line that shows it"}
  ],
  "description_summary": "One or two sentences: does the description match the code?",
  "description_check": [
    {"kind": "wrong" | "missing", "claim": "What the description says (or, for missing, what it leaves out).",
     "actual": "What the code does.", "where": "file:line", "certainty": "certain" | "likely" | "unsure",
     "finding": "f2" | null}
  ],
  "comments_check": [
    {"comment_id": <context.json open_threads[].comment_id>, "stance": "agree" | "disagree" | "fixed" | "unsure",
     "note": "What you read that decides it.", "finding": "f3" | null}
  ],
  "checked": ["Up to ten things you checked and found fine, one sentence each."],
  "since_last": null,
  "reply_drafts": []
}
```

## What finalize.py enforces

| Field | Rule |
|---|---|
| the draft | `draft_sealed.json` must exist: the first pass was saved before the description was opened |
| `brief.what` | 1-3 sentences, each 10-320 characters |
| `brief.before`, `brief.after` | 5-320 characters |
| `brief.scenario` | optional; `case`, `before`, `after` each 5-300 characters |
| `brief.flow` | empty, or 3-6 steps of 2-60 characters; `flow_changed` holds indexes into it |
| `brief.risk.could_break` | at most 5 items of 5-240 characters |
| `recommendation` | `reason` 5-240 characters. The verdict is worked out; if you write one it must match |
| `brief.risk.reversibility` | 2-400 characters |
| `findings[].live_on_merge` | true or false on every blocker and should-fix |
| `findings` | at most 25; `id` unique; `severity` one of blocker, should-fix, question, nit |
| `findings[].comment` | 1-600 characters (aim for under 300) |
| `findings[].evidence` | 10-500 characters |
| `findings[].path` + `line` | a line of the new file that is in the diff (`bundle.files[].commentable`), or both `null` |
| `draft_resolution` | one row for every finding of the sealed draft. `kept` and `revised` name the finding it became; `revised` needs `why`; `dropped` needs `why` and `confirmed_in` |
| `description_summary` | 10-400 characters, whenever the PR has a description |
| `description_check` | at most 30; `certain` entries must name a finding |
| `comments_check` | one row for every open thread someone else started (the newest 40). `agree` must name a finding whose `duplicate_of` is a comment of that thread |
| `checked` | at most 10 items of 5-240 characters |

- `duplicate_of` is `null` or `{"comment_id": <id of the existing comment that already says this>}`.
- `map` groups are `core`, `plumbing`, `tests`, `mechanical`, `docs`, `infra`. List files in the
  order to read them. Files you leave out are added in their default group.
- A nit's comment gets the "Nit:" prefix added if you leave it off.
- `since_last` is only for a PR the reviewer already reviewed (`bundle.my_last_review` is set):
  `{"summary": ["what changed since their review, at most 5 sentences"],
    "my_comments": [{"comment_id": <id of one of the reviewer's own comments>, "state": "addressed" | "not_addressed" | "unclear", "note": "why"}]}`
  Every thread in the bundle with `"mine": true` must be covered.
- `reply_drafts` must hold one entry for every item in `bundle.needs_my_reply`:
  `{"comment_id": <that id>, "draft": "the reply, 1-800 characters"}`.
- Never write the snippet, verdict line, reading time, finding status or other reviewers' threads:
  the script fills those.
