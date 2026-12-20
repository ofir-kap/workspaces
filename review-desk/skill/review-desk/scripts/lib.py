#!/usr/bin/env python3
"""Shared by the Review Desk scripts: the organisation's settings, small text helpers, and the check that a
reference such as `src/a/b.py:40` names a real line of the checked-out code. No AI, no network."""
import base64
import gzip
import json
import re
from pathlib import Path

SKILL_VERSION = "12"
SEVERITIES = ("blocker", "should-fix", "question", "nit")
# How much a finding weighs in the suggestion. A change from a higher to a lower number is a removal and has to be shown.
WEIGHT = {"blocker": 3, "should-fix": 2, "question": 2, "nit": 1}
VERDICTS = ("no_blocking_findings", "ask", "request_changes")
MAX_DRAFT = 25      # findings in the code-only draft
MAX_FINDINGS = 40   # findings in the review that nobody else has raised; ones with duplicate_of do not count
MAX_THREADS = 60    # threads from other people that get a stance; older ones are counted and reported as not judged
COMMENT = re.compile(r"<!--.*?-->", re.S)
DETAILS = re.compile(r"<details>(?:(?!<details>).)*?</details>", re.S | re.I)
TAG = re.compile(r"</?[a-zA-Z][^>\n]*>")


def config() -> dict:
    return json.loads((Path(__file__).resolve().parent.parent / "config.json").read_text())


def load(path: Path) -> dict | None:
    if not path.exists():
        return None
    doc = json.loads(path.read_text())
    return doc.get("data", doc) if isinstance(doc, dict) else None


def load_bundle(d: Path) -> dict | None:
    """Everything collect.py gathered. It stays packed under .sealed so that the part the second pass is not meant to
    read (what other reviewers concluded) is not lying open next to context.json. An older work directory has bundle.json."""
    packed = d / ".sealed" / "bundle.b64"
    if packed.exists():
        return json.loads(gzip.decompress(base64.b64decode(packed.read_bytes())))
    return load(d / "bundle.json")


def short(text: str | None, n: int = 280) -> str:
    text = " ".join((text or "").split())
    return text if len(text) <= n else text[: n - 1] + "…"


def text_ok(value: object, lo: int, hi: int) -> bool:
    return isinstance(value, str) and lo <= len(value.strip()) <= hi


def plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def patch_lines(patch: str | None) -> dict[int, str]:
    """New-file line number -> text, for every line GitHub accepts an inline comment on."""
    lines: dict[int, str] = {}
    n = 0
    for raw in (patch or "").splitlines():
        m = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)", raw)
        if m:
            n = int(m.group(1))
        elif raw.startswith("-") or raw.startswith("\\"):
            continue
        elif n:
            lines[n] = raw[1:]
            n += 1
    return lines


def added_lines(patch: str | None) -> set[int]:
    """New-file line numbers this PR adds or changes."""
    out: set[int] = set()
    n = 0
    for raw in (patch or "").splitlines():
        m = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)", raw)
        if m:
            n = int(m.group(1))
        elif raw.startswith("-") or raw.startswith("\\"):
            continue
        elif n:
            if raw.startswith("+"):
                out.add(n)
            n += 1
    return out


def trim_bot(body: str | None, limit: int, url: str = "") -> str:
    """A bot's comment without its markup, folded sections and bulk: the point it makes, at a fixed length."""
    raw = body or ""
    text = COMMENT.sub("", raw)
    while DETAILS.search(text):
        text = DETAILS.sub("", text)
    text = TAG.sub("", text)
    if len(text.strip()) < 10:  # the whole comment sat inside a folded section
        text = TAG.sub("", COMMENT.sub("", raw))
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    if len(text) > limit:
        text = text[:limit].rstrip() + f" … [cut: {len(text)} characters in full{', at ' + url if url else ''}]"
    return text


TOKEN = re.compile(r"(?<![\w./@+-])([\w./@+-]*[\w@+-])(?::|#L)(\d+)")
NAME = re.compile(r"(?<![\w./@+-])([\w./@+-]*[\w@+-])")


class Refs:
    """Checks references to code. `path:line` counts when the path, written from the repository root, is a file of the
    checkout and has that line. A file this PR deletes counts by its path alone. Without a checkout only the shape is checked."""

    def __init__(self, root: str | None, files: list[dict]):
        self.root = Path(root) if root and Path(root).is_dir() else None
        self.pr = {f["path"]: f for f in files}
        self.added = {f["path"]: added_lines(f.get("patch")) for f in files}
        self._count: dict[str, int] = {}

    def resolve(self, token: str) -> str | None:
        token = token.lstrip("./") if token.startswith("./") else token
        if token in self.pr:
            return token
        if self.root is None:
            return token if ("/" in token or re.search(r"\.[A-Za-z]\w{0,7}$", token)) and token.lower() not in ("e.g", "i.e") else None
        if ".." in token.split("/") or token.startswith("/"):
            return None
        if (self.root / token).is_file():
            return token
        tail = [p for p in self.pr if p.endswith("/" + token)]  # a file of this PR may be named by the end of its path
        return tail[0] if len(tail) == 1 else None

    def count(self, path: str) -> int | None:
        if self.root is None or not (self.root / path).is_file():
            return None
        if path not in self._count:
            try:
                self._count[path] = len((self.root / path).read_text(errors="replace").splitlines())
            except OSError:
                return None
        return self._count[path]

    def find(self, text: object) -> list[tuple[str, int]]:
        out = []
        for m in TOKEN.finditer(text if isinstance(text, str) else ""):
            path, line = self.resolve(m.group(1)), int(m.group(2))
            if not path:
                continue
            total = self.count(path)
            if (self.pr.get(path) or {}).get("status") == "removed" or total is None or 1 <= line <= total:
                out.append((path, line))
        return out

    def has(self, text: object) -> bool:
        return bool(self.find(text))

    def names_file(self, text: object) -> bool:
        return any(self.resolve(m.group(1)) for m in NAME.finditer(text if isinstance(text, str) else "")
                   if "." in m.group(1) or "/" in m.group(1))

    def existing(self, text: object) -> list[tuple[str, int]]:
        """References to code that was there before this PR: not a line this PR adds or changes."""
        return [(p, n) for p, n in self.find(text) if n not in self.added.get(p, set()) and (self.pr.get(p) or {}).get("status") != "added"]

    def why_not(self, text: object) -> str:
        """Says what is wrong with a text that should carry a reference and does not."""
        tokens = [(m.group(1), int(m.group(2))) for m in TOKEN.finditer(text if isinstance(text, str) else "")]
        if not tokens:
            return "it names no path:line"
        notes = []
        for token, line in tokens[:3]:
            path = self.resolve(token)
            if not path:
                notes.append(f"{token} is not a file in the checkout (write the path from the repository root)")
            else:
                notes.append(f"{path} has {self.count(path)} lines, not {line}")
        return "; ".join(notes)


def to_judge(bundle: dict) -> dict:
    """Everything other people wrote that the second pass has to take a position on."""
    me, author = bundle["me"], bundle["author"]
    threads = [t for t in bundle["threads"] if not t["mine"] and not (t.get("resolved") is True and t.get("outdated") is not False)]
    person = lambda x: not x.get("bot") and not x.get("bot_written") and x["by"] not in (me, author) and (x.get("body") or "").strip()
    return {"threads": threads[-MAX_THREADS:], "not_judged": max(0, len(threads) - MAX_THREADS),
            "conversation": [c for c in bundle["conversation"] if person(c)],
            "reviews": [r for r in bundle["reviews"] if person(r)]}


def dup_keys(value: object) -> list[tuple[str, int]]:
    """duplicate_of names one or more existing comments: {"comment_id": 1}, {"comment_ids": [1, 2]} or {"review_id": 3}."""
    if not isinstance(value, dict):
        return []
    ids = [("c", i) for i in ([value["comment_id"]] if value.get("comment_id") is not None else []) + list(value.get("comment_ids") or [])]
    return ids + ([("r", value["review_id"])] if value.get("review_id") is not None else [])


def verdict_for(findings: list, unsettled: int = 0) -> str:
    """The suggestion, worked out from the open findings alone. Every open finding counts, whoever raised it first:
    a point someone already made is not posted again, but it still stands. A comment from someone else that the
    review could not settle also stands in the way of "no blocking findings"."""
    open_ = [f for f in findings if f.get("status") != "withdrawn"]
    if any(f["severity"] == "blocker" for f in open_):
        return "request_changes"
    if unsettled or any(f["severity"] in ("should-fix", "question") for f in open_):
        return "ask"
    return "no_blocking_findings"


def unsettled(others: list | None) -> int:
    return sum(1 for o in others or [] if o.get("stance") == "unsure" and o.get("resolved") is not True)


def verdict_line(doc: dict) -> str:
    """The one-line count shown on the card. Computed, never written by hand. It says what was found and what was
    not covered; it never says a change is safe."""
    findings = doc.get("findings") or []
    open_ = [f for f in findings if f.get("status") != "withdrawn"]
    live = [f for f in open_ if not f.get("duplicate_of")]
    count = lambda fs, *sev: sum(1 for f in fs if f["severity"] in sev)
    b, c, n = count(open_, "blocker"), count(open_, "should-fix", "question"), count(live, "nit")
    raised = count(open_, "blocker", "should-fix", "question") - count(live, "blocker", "should-fix", "question")
    note = "" if not raised else " (already raised)" if raised == b + c else f" ({raised} already raised)"
    parts = ([plural(b, "blocker")] if b else []) + ([plural(c, "thing") + " to check"] if c else [])
    if parts:
        parts[-1] += note
    u = unsettled(doc.get("others"))
    if u:
        parts.append(plural(u, "comment") + " not settled")
    if not parts:
        parts = ["No blocking findings"]
    if n:
        parts.append(plural(n, "nit"))
    first, notes = doc.get("first_read") or {}, doc.get("notes") or {}
    if doc.get("known_risks"):
        parts.append(plural(len(doc["known_risks"]), "known risk"))
    unv = sum(1 for k in (doc.get("description") or {}).get("checks") or [] if k.get("kind") == "unverified")
    if unv:
        parts.append(plural(unv, "claim") + " not verifiable")
    if first.get("not_read"):
        parts.append(plural(len(first["not_read"]), "file") + " not read")
    if first.get("blind") is False:
        parts.append("first pass not blind")
    if doc.get("overflow"):
        parts.append(f"{doc['overflow']} more not listed")
    if notes.get("not_judged"):
        parts.append(plural(notes["not_judged"], "thread") + " not judged")
    if notes.get("thread_state") == "unknown":
        parts.append("resolved threads not known")
    sl = doc.get("since_last")
    if sl and sl.get("my_comments"):
        done = sum(1 for m in sl["my_comments"] if m["state"] == "addressed")
        parts.insert(0, f"{done} of {len(sl['my_comments'])} of your comments addressed")
    return " · ".join(parts)


def nit_prefix(comment: str, severity: str | None) -> str:
    """A nit's comment starts with "Nit:", and no other comment does."""
    comment = (comment or "").strip()
    has = re.match(r"(?i)^nit\s*[:,-]\s*", comment)
    if severity == "nit" and not comment.lower().startswith("nit"):
        return "Nit: " + comment[:1].lower() + comment[1:]
    if severity != "nit" and has:
        rest = comment[has.end():]
        return rest[:1].upper() + rest[1:]
    return comment


def check_risks(rows: object, refs: Refs, tag: str, errors: list[str]) -> list[dict]:
    """A risk this PR carries the same way existing code already does. Both ends have to be real lines of code,
    and the precedent has to be code that was there before this PR."""
    if rows is None:
        return []
    if not isinstance(rows, list) or len(rows) > 10:
        errors.append(f"{tag} must be a list of at most 10")
        return []
    out = []
    for i, r in enumerate(rows):
        t = f"{tag}[{i}]"
        if not (isinstance(r, dict) and text_ok(r.get("risk"), 10, 300)):
            errors.append(f"{t}: 'risk' must say the risk in 10-300 characters")
            continue
        if not refs.has(r.get("here")):
            errors.append(f"{t}: 'here' must be the path:line in this PR that carries the risk ({refs.why_not(r.get('here'))})")
        if not refs.existing(r.get("precedent")):
            why = refs.why_not(r.get("precedent")) if not refs.has(r.get("precedent")) else "that line is added by this PR"
            errors.append(f"{t}: 'precedent' must be a path:line of code that was there before this PR and carries the same risk "
                          f"({why}). With no precedent it is a finding")
        out.append({"risk": r["risk"].strip(), "here": str(r.get("here") or "").strip(), "precedent": str(r.get("precedent") or "").strip()})
    return out
