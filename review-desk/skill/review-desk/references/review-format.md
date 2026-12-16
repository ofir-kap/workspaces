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

**There is no expected outcome.** Do not aim for an approval, for a number of findings or for a
tone. What earlier reviews concluded says nothing about this one. Report what the code shows: a
clean change gets an empty list, a flawed one gets every flaw.

**Be complete, and only report what you can show.** Report every problem you can point to in the
code, large or small; small ones are nits and are still reported. A nit is something the author
would plausibly change: leave out what the formatter or the linter owns, and pure taste that makes
no difference to a reader. Each finding names what you read
that shows it, with file and line, in `evidence`. Something you suspect but cannot show is not a
finding. It becomes a `question` only when you can name the exact line that makes it doubtful and
the answer that would make it a defect; general curiosity is not a question. You confirm by
reading; do not install dependencies or run the test suite.

**Be exact about outcomes.** An exception that reaches the caller, an error response and an empty
result are three different things. Name the error, the value and who receives it.

**Judge the PR as what it is.** Follow anything this diff changes to wherever it is used, in any
module or product. Do not review existing behaviour that the diff does not touch, and do not bring
in another product's concerns unless this change reaches it.

**Judge it against how the codebase already works.** A risk that every change of this kind carries
here, and that this PR handles the way its neighbours do, is a property of the codebase and not a
defect of this PR: say so in `checked`. It becomes a finding only when this PR makes it worse, or
handles it differently from the code around it.

### What to check

Go through these for the changed code. Skip one only when the diff cannot touch it (a docs-only
change has no callers), and let `traced` and `checked` show what you covered, so that an empty
findings list can be trusted.

1. **The logic itself.** Read every changed function in full, not only the changed lines. Does each
   condition, loop, default and return do what the surrounding code needs? Look for inverted or
   incomplete conditions, a wrong variable, an unhandled branch, changed ordering, state that is
   mutated or shared, and, in async code, a missing `await` or a blocking call.
2. **Callers and contracts.** For each changed function, signature, default, return value or
   raised error: search the whole repository for who calls it. Does every caller still get what it
   expects? The same for a
   changed API, event, schema or config contract and whoever consumes it.
3. **Data that outlives the change.** For any value that is stored, cached, queued, emitted or
   shared and that this diff adds, renames, removes or gives a new meaning: search the whole
   repository, not only the module the PR lives in, for every place it is written and every place
   it is read. Can new code read old data? Can old code read new data, which is what a rollback or
   a mixed deploy means?
4. **Inputs and edge cases.** For each new input, lookup or selection: what happens when the value
   is missing, empty, duplicated, out of range or in a different order? When something picks one
   item out of several, which one does it pick when the obvious one is absent or does not qualify?
5. **Failure paths.** For each new or changed way to fail: what does the caller receive, what is
   logged or emitted, and could someone find the cause from that alone? A failure that used to be
   handled and now propagates, or the reverse, is a behaviour change.
6. **Rollout.** What takes effect on merge, and what only behind a flag, a config value or a
   migration? Is anything that claims to be gated actually outside the gate? Does the order of
   deploy and migration matter?
7. **Security and privacy.** Input that reaches a query, a command or a path; secrets or personal
   data in logs, events or errors; a check on who may do something that is missing or weakened.
8. **Tests.** Do the tests exercise the changed behaviour through real inputs, or does a mock
   stand in for the very logic under test? Which cases from 4 and 5 have no test?
9. **Design and the repository's own rules.** Read the conventions the repository states for
   itself (`AGENTS.md` or `CLAUDE.md` at the root and nearest the changed files) and check the diff
   against them. Where two of them disagree, the one nearest the changed file wins. Beyond those: logic that already exists elsewhere, something placed where it does
   not belong, an interface that is easy to misuse, dead or unreachable code. These are findings
   too, usually nits.
10. **Cost.** Work repeated inside a loop, repeated calls to an external system or the database,
    something that grows with input size where it did not before.
11. **Docs.** Documentation and comments in the diff that no longer match the behaviour.

### Severity

Rate each finding by its consequence in production on the path the change is meant to run: after
it merges, and once any flag it adds is turned on.

- `blocker`: wrong behaviour, lost or unreadable data, a broken flow, a security hole, or something
  that cannot be undone.
- `should-fix`: a real defect or gap that is less than that: a reachable case with a wrong result,
  an unhandled case, behaviour that changes outside what the PR sets out to change, a wrong
  statement that someone will act on.
- `nit`: minor duplication, naming, a log level, a design preference, a missing test for something
  that does work.
- `question`: as defined above.

One thing lowers a level, by one step: the harm needs an event outside normal operation, such as a
rollback, a failed or partial deploy, or a manual mistake. The same harm in normal operation is one
level higher. Nothing else moves a level: not that the author explained it, not that it is unlikely
to be noticed, not that it sits behind a flag (say in the comment that it does), and not a wish to
make a point. When the consequence depends on something you could not establish, say so in
`evidence` and rate what you can show.

The second pass may raise or lower a draft finding when the code supports it: mark it `revised` and
say why. A draft `question` that the description or a comment answers is settled by checking the
answer against the code: it becomes a finding at the level the confirmed answer gives it, or it is
dropped.

### The suggestion

You do not choose the suggestion. `finalize.py` works it out from the open findings:

- `request_changes`: there is a blocker.
- `ask`: there is a should-fix or a question, and no blocker.
- `approve`: none of those is open. Open nits do not prevent it.

A finding someone else already raised is not posted again, but the problem is still in the PR and
still counts. You write only `recommendation.reason`: one plain sentence naming the finding that
decides it, or, for an approval, what you covered. If the suggestion looks wrong to you, a finding
is rated wrong: fix the finding.

### Second pass: the description

The description is the author's account. Treat every statement in it as a claim. Only the author's
own text counts: a summary or walkthrough that a bot appended to the description is a comment by
that bot, not a claim by the author.

- **Compare it with your draft, both ways.** Where it says something your draft did not expect,
  go back to the code: either you misread the code, or the description is wrong.
- **If you misread the code,** fix or drop the draft finding, and say in `draft_resolution` where
  the code shows it. A draft finding is dropped only when the code shows it was wrong. That the
  description calls something intended or safe is not a reason by itself: go and confirm it.
- **If the description states a trade-off openly** and the code matches what it says: when the
  consequence is a defect (a should-fix or worse), it stays a finding at that level, and the
  comment says the author has stated it, so the reviewer can decide whether to accept it. When it
  would only be a nit, drop it (`confirmed_in` is where the code matches the description) and
  mention it in `checked`: repeating the author's own note back to them is noise. This is about
  your own draft findings. A point that another reviewer has open, and that you agree is still a
  problem, stays a finding whatever the description says about it.
- **If the description is wrong,** list it in `description_check`. When you are certain the code
  and the description differ, it must also be a finding, rated by what relying on the wrong
  statement would cause: a `should-fix` when a reviewer, an operator or a later reader would act on
  it, a `nit` when it is a harmless inaccuracy.
- **If the code does something the description does not mention,** list it with kind `missing`.
  Raise it as a finding when it changes behaviour a reviewer would not expect from the description;
  a harmless omission is listed and not raised.
- **If the description claims something the code cannot tell you** (the state of a flag in
  production, what was agreed elsewhere, a number from a dashboard), list it with kind
  `unverified`, so the reviewer knows it was not checked.
- Behaviour the description states as the goal is not a defect by itself. Its side effects are.

### Second pass: other people's comments

Read every open thread, from bots and people alike. A thread marked outdated (the lines under it
changed) still needs a position: the problem is usually either fixed or still there. For each one
decide, by reading the code at the PR's current head, whether it is right:

- `agree`: the comment is right and the problem is still there. Add it as a finding with
  `duplicate_of` set to that comment, at the severity you would give it yourself, even though it
  will not be posted twice.
- `disagree`: the comment is wrong, or the fix it suggests is. Say what you read that shows it.
- `fixed`: it was right and the current code no longer has the problem.
- `unsure`: you could not tell. Say what you would need.

A draft finding that turns out to repeat someone's comment is `kept`, with `duplicate_of` added.
Give each comment the same scrutiny as your own findings: a commenter being confident, or being a
person and not a bot, is not evidence. Do not fold someone else's point into a different finding of
yours: a separate problem gets its own entry.

### On a re-review

`code.json` says what the first pass covers in `scope`:

- `"full"`: review the whole PR at its current head. This is every first review, and also a PR the
  reviewer has been through before when a fresh review was asked for, when nothing can be compared
  (the history was rewritten), or when nothing changed since their review.
- `"since"`: the reviewer has reviewed this PR and it changed afterwards. The file named in
  `since_patch` (`since.patch` in the work directory) is what changed; the first pass covers those
  changes with the same checklist, reading the rest of the PR only as far as the changes need.

Whenever the reviewer has reviewed before (`bundle.my_last_review` is set), the second pass also
reports on each of their own earlier comments in `since_last`; their own threads are handled
there, and `comments_check` covers only threads other people started. When one of the reviewer's
own points is still not addressed, it is also a finding with `duplicate_of` set to that comment, at
the level the reviewer's comment implies: it is their point and it is still open, so `evidence`
only needs to say what the code still shows. Do not bring back a finding the
reviewer dropped (`prev/decisions/<pr>.json`, state "drop") unless the code changed under it.

### Wording

**The brief is for someone who has not opened the PR.** Plain words, no file names in `what`,
`before` and `after`. Say what changes for the product or the caller. Add a `scenario`: one concrete
case, with what happened before and what happens now.

**Comments are short.** One to three sentences, in the reviewer's own voice: what is wrong, and what
you would do instead. No preamble, no praise. A gap that does not need to hold this PR is phrased
as a request for a follow-up ticket. How you confirmed it goes in `evidence`.

**Reply drafts** answer the person directly and briefly: agree and say what happens next, or
disagree with the one fact that decides it. Check their claim against the code first. Do not ask
for code changes in a reply unless the reviewer already did.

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
    {"id": "d1", "severity": "should-fix", "path": "…", "line": 58,
     "comment": "The comment as the reviewer would post it.",
     "evidence": "What you read that shows it, with file and line."}
  ]
}
```

- `changes` lists every behaviour change, up to 30, including ones you find no fault with. It is
  empty only when nothing behaves differently (documentation or comments only). The second pass
  compares the description against this list.
- `traced` has 1 to 20 entries of 10-400 characters, each naming a file. It is the record that the
  checklist was done.
- `reading`: 1 to 8 sentences of 10-400 characters. `changes[].what`: 5-300 characters.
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
      "reversibility": "Your own answer from the code: what happens if this is rolled back after it has run.",
      "recovery": "How to recover, in one sentence, or \"\"",
      "could_break": ["at most five things that break downstream if this is wrong"]
    }
  },
  "recommendation": {"reason": "One sentence naming the finding that decides the suggestion."},
  "map": [
    {"group": "core", "note": "read closely", "files": [{"path": "…", "note": "what to look at here"}]}
  ],
  "findings": [
    {"id": "f1", "severity": "should-fix", "path": "…", "line": 58,
     "comment": "…", "evidence": "…", "duplicate_of": null}
  ],
  "draft_resolution": [
    {"draft": "d1", "outcome": "kept" | "revised" | "dropped", "finding": "f1" | null,
     "why": "What the second pass changed, or why it was wrong.", "confirmed_in": "file:line that shows it"}
  ],
  "description_summary": "One or two sentences: does the description match the code?",
  "description_check": [
    {"kind": "wrong" | "missing" | "unverified", "claim": "What the description says (or, for missing, what it leaves out).",
     "actual": "What the code does (for unverified: why the code cannot settle it).", "where": "file:line",
     "certainty": "certain" | "likely" | "unsure", "finding": "f2" | null}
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
| `findings` | at most 25; `id` unique; `severity` one of blocker, should-fix, question, nit |
| `findings[].comment` | 1-600 characters (aim for under 300) |
| `findings[].evidence` | 10-500 characters |
| `findings[].path` + `line` | a line of the new file that is in the diff (`bundle.files[].commentable`), or both `null` |
| `draft_resolution` | one row for every finding of the sealed draft. `kept` and `revised` name the finding it became; `revised` needs `why`; `dropped` needs `why` and `confirmed_in` |
| `description_summary` | 10-400 characters, whenever the PR has a description |
| `description_check` | at most 30; an entry of kind `wrong` that is `certain` must name a finding |
| `comments_check` | one row for every open thread someone else started (the newest 40), with a `note` of 5-400 characters. `agree` must name a finding whose `duplicate_of` is a comment of that thread |
| `checked` | at most 10 items of 5-240 characters |

- `duplicate_of` is `null` or `{"comment_id": <id of the existing comment that already says this>}`.
- `map` groups are `core`, `plumbing`, `tests`, `mechanical`, `docs`, `infra`. List files in the
  order to read them. Files you leave out are added in their default group.
- A nit's comment gets the "Nit:" prefix added if you leave it off.
- `since_last` is required for a PR the reviewer already reviewed (`bundle.my_last_review` is set), and only then:
  `{"summary": ["what changed since their review, at most 5 sentences"],
    "my_comments": [{"comment_id": <id of one of the reviewer's own comments>, "state": "addressed" | "not_addressed" | "unclear", "note": "why"}]}`
  Every thread in the bundle with `"mine": true` must be covered.
- `reply_drafts` must hold one entry for every item in `bundle.needs_my_reply`:
  `{"comment_id": <that id>, "draft": "the reply, 1-800 characters"}`.
- Never write the snippet, verdict line, reading time, finding status or other reviewers' threads:
  the script fills those.
