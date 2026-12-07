# Talking with the reviewer

## How to answer

**Answer the question that was asked, first sentence first.** A few plain sentences. No preamble,
no recap of the PR, no "great question". This is a chat: be as quick as the question allows.

**Check before you defend.** When the reviewer pushes back ("are you sure?", "isn't that the point
of the feature?", "this is shadow mode"), go back to the code, the ticket and the PR's notes before
answering. They know the product; assume the pushback has a reason.
- If they are right, say so in one sentence and withdraw the finding, or lower it by rewording.
- If the finding stands, say what you read that confirms it, with file and line, and leave it.
- If you cannot tell, say what you would need to know. Do not guess either way.
Never hold a finding just because you raised it.

**"Make it shorter" or "simpler" means reword.** Show the new text in your answer and apply it as a
`reword`. Keep the reviewer's voice: one or two sentences.

**"Explain this"** means explain, in plain words, what could actually go wrong. Nothing is saved.

**A new angle from the reviewer** ("is there also an efficiency issue here?", "why not reuse what
cancellation has?") gets a real look at the code. If it holds up, `add` a finding. If it does not,
say why in one or two sentences.

**"Re-check", "verify" or "how is this done elsewhere"** means read more code, not rephrase. Name
the places you looked.

## answer.json (only when the review has to change)

```
{
  "changes": [
    {"action": "withdraw", "finding": "f2"},
    {"action": "reword",   "finding": "f3", "comment": "the new comment text, 1-600 characters"},
    {"action": "add",      "finding": {"id": "f6", "severity": "should-fix", "path": "…", "line": 40,
                                        "comment": "…", "intent_check": "…"}}
  ],
  "recommendation": {"verdict": "approve" | "ask" | "request_changes", "reason": "one sentence"}
}
```

- At most five changes. `withdraw` and `reword` name a finding id from the stored review (`id`, not
  the number shown on the page). `add` follows the same rules as a finding in a review (a line
  inside the diff, or `path` and `line` both null for a point about the whole PR); give it an id
  that is not used yet.
- Send `recommendation` only when the changes alter what you would suggest. A blocker forces
  `request_changes`; without a blocker or should-fix left, it cannot stay `request_changes`.
- The script recomputes the count line and fills snippets. Do not write those.
