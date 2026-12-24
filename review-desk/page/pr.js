"use strict";
/* One PR: the prepared review, the reader's decisions on it, replies, and the verdict bar. */
const SEV = { blocker: ["Blocker", "sev-blocker"], "should-fix": ["Should fix", "sev-fix"], nit: ["Nit", "sev-nit"], question: ["Question", "sev-q"] };
const GROUPS = { core: "Core logic", plumbing: "Plumbing", tests: "Tests", mechanical: "Mechanical", docs: "Docs", infra: "Infra" };

/* The reader's decisions for the open PR. Kept in memory while editing, saved a moment after each change, never from render. */
const Dec = {
  local: {},
  get(n, rv) {
    let d = this.local[n];
    if (!d) {
      const s = App.store.decisions[n];
      d = this.local[n] = Object.assign({ head_sha: null, findings: {}, verdict: null, summary: "", posted: null, replies: {} }, s ? JSON.parse(JSON.stringify(s)) : {});
      d.findings = d.findings || {}; d.replies = d.replies || {};
    }
    if (rv && rv.head_sha && d.head_sha !== rv.head_sha) { d.head_sha = rv.head_sha; d.findings = {}; }
    /* A re-review of the same commit writes new findings under the same ids, so keep/drop/edit choices made on the earlier one do not carry over. */
    if (rv && rv.finished_at && d.review_at !== rv.finished_at) { if (d.review_at) d.findings = {}; d.review_at = rv.finished_at; }
    return d;
  },
  save(n) { saveSoon("decisions/" + n, () => JSON.parse(JSON.stringify(Dec.local[n]))); },
  saveNow(n) { clearTimeout(soonTimers["decisions/" + n]); return saveDoc("decisions/" + n, JSON.parse(JSON.stringify(Dec.local[n]))); },
};

function codeBox(lines) {
  const box = el("div", "codebox"), pre = el("pre");
  for (const l of lines) { const s = el("span", "ln" + (l.hit ? " hl" : "")); s.append(el("i", null, String(l.n)), document.createTextNode(l.text)); pre.append(s); }
  box.append(pre); box.tabIndex = 0; box.setAttribute("role", "region"); box.setAttribute("aria-label", "Code");
  return box;
}
/* Reference sections start folded: the page leads with the suggestion, what the PR is, and the findings. */
const foldOpen = {};
function fold(p, key) {
  const h3 = p.firstChild.querySelector("h3"), b = el("button", "g-toggle"); b.type = "button";
  b.append(el("span", "chev", "▾"), h3.cloneNode(true)); h3.replaceWith(b);
  const apply = () => { const o = !!foldOpen[key]; p.classList.toggle("collapsed", !o); [...p.children].slice(1).forEach(c => { c.hidden = !o; }); b.setAttribute("aria-expanded", String(o)); };
  b.onclick = () => { foldOpen[key] = !foldOpen[key]; apply(); };
  apply(); return p;
}
function panel(title, right, id) {
  const s = el("section", "panel"); if (id) { s.id = id; s.style.scrollMarginTop = "76px"; }
  const ph = el("div", "ph"); ph.append(el("h3", null, title)); if (right) ph.append(typeof right === "string" ? el("span", "asof", right) : right);
  s.append(ph); return s;
}
function flowList(steps, changed) {
  const ol = el("ol", "flowlist"); ol.setAttribute("aria-label", "Flow");
  steps.forEach((s, i) => { if (i) ol.append(el("li", "arrow", "↓")); ol.append(el("li", changed.includes(i) ? "new" : null, s)); });
  return ol;
}

/* A file's place on the PR's "Files changed" page. GitHub anchors each file there by the SHA-256 of its path;
   until that is worked out, or where the browser cannot work it out, the link opens the changes page itself. */
function fileLink(rec, path) {
  const base = (rec.url || prUrl(rec.n)).replace(/\/+$/, "") + "/files", a = extLink("path", path, base);
  a.dataset.tip = "Open this file in the PR's changes on GitHub";
  try {
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(path)).then(buf => { a.href = base + "#diff-" + [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join(""); }, () => {});
  } catch (e) { /* the plain link stands */ }
  return a;
}

/* Where a finding came from: the code-only first read, the comparison with the description, or a chat. */
const ORIGIN = { "second pass": ["Found on the second pass", "p-muted"], chat: ["Added in the chat", "p-muted"] };
const toFinding = (st, fid, rv) => { const f = (rv.findings || []).find(x => x.id === fid); return f ? btn("btn sm quiet", "Finding " + f.n, () => { const c = document.getElementById("f-" + st.n + "-" + f.id); if (c) c.scrollIntoView({ block: "center" }); }) : null; };

/* What the description says against what the code does. A difference the review is certain of is also a finding. */
function descriptionPanel(rv, st) {
  const d = rv.description; if (!d || (d.empty && !(d.checks || []).length)) return null;
  const checks = d.checks || [], n = checks.length;
  const diffs = checks.filter(c => c.kind !== "unverified").length, unv = n - diffs;
  const p = panel("Description vs code", [diffs ? diffs + (diffs === 1 ? " difference" : " differences") : "No differences found", unv ? unv + " not verifiable" : ""].filter(Boolean).join(" · "), "s-desc"), pb = el("div", "pb since");
  if (d.summary) pb.append(el("p", null, d.summary));
  const KIND = { wrong: ["Says otherwise", "bug"], missing: ["Not mentioned", "check"], unverified: ["Could not verify", "muted"] }, SURE = { likely: "Likely, not certain.", unsure: "Not sure." }, list = el("div");
  for (const c of checks) {
    const k = KIND[c.kind] || KIND.wrong, r = el("div", "mine"), a = el("span", "a");
    a.append(document.createTextNode((c.kind === "unverified" ? "" : "The code: ") + c.actual + (c.where ? " (" + c.where + ")" : "") + (c.kind !== "unverified" && SURE[c.certainty] ? " " + SURE[c.certainty] : "") + " "));
    const link = c.finding && toFinding(st, c.finding, rv); if (link) a.append(link);
    r.append(el("span", "pill p-" + k[1], k[0]), el("span", "q", "The description: " + c.claim), a); list.append(r);
  }
  if (n) pb.append(list);
  p.append(pb); return p;
}
/* The first pass, written from the code before the description and the comments were opened, and what the second pass did with it. */
function firstReadPanel(rv, st) {
  const fr = rv.first_read; if (!fr) return null;
  const p = panel("First read: the code alone", fr.blind === false ? "Not blind: this session had already seen the description" : fr.by === "subagent" ? "By a separate agent that was given only the code" : "Written before the description and comments were opened", "s-first"), pb = el("div", "pb since");
  const list = (label, items, text) => { if (!(items || []).length) return; pb.append(el("div", "lbl", label)); const ul = el("ul"); for (const x of items) ul.append(el("li", null, text(x))); pb.append(ul); };
  list("What the change does", fr.reading, x => x);
  if (fr.files_read) {
    const r = fr.files_read, nr = fr.not_read || [], bits = [["full", "read in full"], ["changed functions", "changed functions read"], ["diff only", "diff only"]].filter(k => r[k[0]]).map(k => r[k[0]] + " " + k[1]);
    if (nr.length) bits.push(nr.length + " not read: " + nr.slice(0, 5).join(", ") + (nr.length > 5 ? " and " + (nr.length - 5) + " more" : ""));
    pb.append(el("div", "lbl", "Files"), el("p", null, bits.join(" · ") || "None"));
  }
  list("Behaviour changes found", fr.changes, x => x.what + (x.path ? " (" + x.path.split("/").pop() + ")" : ""));
  if (!(fr.changes || []).length && fr.no_change_reason) pb.append(el("div", "lbl", "Behaviour changes found"), el("p", null, "None. " + fr.no_change_reason));
  list("Followed outside the diff", fr.traced, x => x);
  const ANS = [["callers", "Callers"], ["new_reads_old", "New code reading old data"], ["old_reads_new", "Old code reading new data"], ["failure_paths", "Failure paths"], ["outside_gate", "Takes effect on merge"]];
  list("Checked for every change", ANS.filter(a => (fr.answers || {})[a[0]]), a => a[1] + ": " + fr.answers[a[0]]);
  if ((fr.findings || []).length) {
    pb.append(el("div", "lbl", "Draft findings, and what became of them"));
    const OUT = { kept: ["Kept", "ok"], revised: ["Revised", "check"], dropped: ["Dropped", "muted"], stated_by_author: ["Stated by the author", "muted"] }, box = el("div");
    for (const f of fr.findings) {
      const o = OUT[f.outcome] || OUT.kept, r = el("div", "mine"), a = el("span", "a");
      a.append(document.createTextNode((f.why || "") + (f.confirmed_in ? " (" + f.confirmed_in + ") " : " ")));
      const link = f.finding && toFinding(st, f.finding, rv); if (link) a.append(link);
      r.append(el("span", "pill p-" + o[1], o[0]), el("span", "q", f.comment), a); box.append(r);
    }
    pb.append(box);
  }
  p.append(pb); return p;
}

function findingEl(f, st) {
  const d = st.dec, cur = () => d.findings[f.id] || {};
  const wdNow = () => f.status === "withdrawn" && !cur().restored;
  const keep = () => !wdNow() && (cur().state || f.default || "keep") === "keep", text = () => cur().text != null ? cur().text : f.comment;
  const set = patch => { d.findings[f.id] = Object.assign({}, cur(), patch); Dec.save(st.n); };
  const card = el("article", "finding"); card.id = "f-" + st.n + "-" + f.id; card.style.scrollMarginTop = "84px";
  const h = el("div", "f-h"), sev = SEV[f.severity] || SEV.nit, status = el("span", "f-status");
  h.append(el("span", "f-num", String(f.n)), el("span", "pill " + sev[1], sev[0]), el("span", "f-loc", f.general ? "Whole PR · goes in the review summary" : f.path + ":" + f.line), status);
  if (f.description_mismatch) h.insertBefore(el("span", "pill p-check", "Description mismatch"), status);
  if (ORIGIN[f.origin]) h.insertBefore(el("span", "pill " + ORIGIN[f.origin][1], ORIGIN[f.origin][0]), status);
  const inner = el("div", "f-in"), body = el("div"); let p = el("p", "f-text", text()); body.append(p);
  const notes = el("div", "f-notes");
  if (f.evidence) notes.append(el("span", "intent", "Evidence: " + f.evidence));
  else if (f.intent_check) notes.append(el("span", "intent", "Checked against the ticket: " + f.intent_check));
  if (f.duplicate_of) { const dup = el("span", "dup"); dup.append(document.createTextNode("Already raised by " + (f.duplicate_of.bot ? botName(f.duplicate_of.by) : f.duplicate_of.by) + (f.duplicate_of.excerpt ? ": “" + cut(f.duplicate_of.excerpt, 140) + "” " : " ")), extLink(null, "Open ↗", f.duplicate_of.url)); notes.append(dup); }
  if (f.status === "reworded" && f.previous_comment) notes.append(el("span", null, "Reworded" + (f.severity_was ? ", was " + (SEV[f.severity_was] || [f.severity_was])[0].toLowerCase() : "") + ". Before: " + f.previous_comment));
  const acts = el("div", "f-acts"), seg = el("div", "seg");
  const keepB = btn(null, "Keep", () => { set({ state: "keep" }); sync(); }), dropB = btn("neg", "Drop", () => { set({ state: "drop" }); sync(); }); seg.append(keepB, dropB);
  const editB = btn("btn sm", "Edit"), resetB = btn("btn sm quiet", "Use original", () => { const c = Object.assign({}, cur()); delete c.text; d.findings[f.id] = c; Dec.save(st.n); sync(); });
  editB.onclick = () => {
    const open = body.querySelector("textarea");
    if (open) { const v = open.value.trim(); if (v && v !== f.comment) set({ text: v }); p = el("p", "f-text", text()); body.replaceChildren(p); editB.textContent = "Edit"; st.editing--; sync(); return; }
    const ta = el("textarea", "f-edit"); ta.value = text(); ta.id = "edit-" + st.n + "-" + f.id; ta.setAttribute("aria-label", "Comment text for finding " + f.n); ta.maxLength = 4000;
    ta.oninput = () => { if (ta.value.trim()) set({ text: ta.value }); };
    body.replaceChildren(ta); editB.textContent = "Done"; st.editing++; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  };
  acts.append(seg, editB, resetB);
  const restoreB = btn("btn sm", "Restore", () => { set({ restored: true, state: "keep" }); sync(); }); h.append(restoreB);
  if (!f.general && f.snippet && f.snippet.length) inner.append(codeBox(f.snippet));
  inner.append(body, notes, acts); card.append(h, inner);
  function sync() {
    const wd = wdNow(); restoreB.hidden = !wd;
    card.classList.toggle("dropped", !keep() && !wd); card.classList.toggle("withdrawn", wd); inner.hidden = wd;
    status.textContent = wd ? "Withdrawn in the chat" + (f.withdrawn_why ? ": " + cut(f.withdrawn_why, 200) : "") : keep() ? "Will be posted" : "Won't be posted";
    keepB.setAttribute("aria-pressed", String(keep())); dropB.setAttribute("aria-pressed", String(!keep()));
    if (!body.querySelector("textarea")) p.textContent = text();
    resetB.hidden = cur().text == null;
    st.onChange();
  }
  st.findings.push({ f, keep, text }); sync();
  return card;
}

/* One sentence on why this PR is on the desk, so the page explains itself. */
function whyHere(v, rec) {
  const mine = rec.mine ? mineText(rec) + ". " : "";
  if (v.reason === "New") return "Your review was requested and you have not reviewed it yet.";
  if (v.reason === "Re-requested") return mine + "Your review was requested again.";
  if (v.reason === "Added by you") return "You added this PR yourself. Nobody requested your review.";
  if (v.reason === "Changed after approval" || v.reason === "Changed since your review") return mine + (changedText(rec) || "It changed since then") + ", so it is back with you.";
  if (v.reason === "Reply needed") {
    const r = v.replies[0], more = v.replies.length - 1;
    return mine + r.from + (r.kind === "thread" ? " answered in a thread you commented in " : " mentioned you ") + agoText(r.at) + (more ? ", and " + more + " more " + (more === 1 ? "reply is" : "replies are") + " waiting" : "") + ". Nothing else needs you here.";
  }
  if (v.group === "author") return mine + "It is with the author now.";
  if (v.group === "approved") return mine + "It has not been merged yet.";
  return "";
}
function replyPanel(st, r, draft) {
  const rec = st.rec, d = st.dec, conv = r.kind === "conversation";
  const s = panel("Reply to " + r.from, conv ? "In the PR conversation" : r.path + (r.line ? ":" + r.line : "")), pb = el("div", "pb");
  const th = el("div", "thread");
  for (const m of r.thread || []) { const box = el("div", "msg " + (isMe(m.by) ? "me" : "them")), by = el("div", "by"); by.append(el("b", null, isMe(m.by) ? "You" : m.by), el("span", null, agoText(m.at))); box.append(by, el("p", null, m.text)); th.append(box); }
  pb.append(th);
  const saved = d.replies[r.id] && d.replies[r.id].text;
  const dl = el("div", "draft-l"); dl.append(el("span", "lbl", "Your reply"), el("span", "asof", saved != null ? "Your edited draft" : draft ? "Drafted with the prepared review" : "No draft was prepared. Write your reply."));
  const ta = el("textarea", "f-edit"); ta.value = saved != null ? saved : (draft && draft.draft) || ""; ta.id = "reply-" + rec.n + "-" + r.id; ta.setAttribute("aria-label", "Your reply to " + r.from);
  ta.onfocus = () => { st.editing++; }; ta.onblur = () => { st.editing = Math.max(0, st.editing - 1); };
  ta.oninput = () => { d.replies[r.id] = Object.assign({}, d.replies[r.id], { text: ta.value }); Dec.save(rec.n); };
  const acts = el("div", "f-acts"), status = el("span", "asof");
  const ask = resolve => {
    const text = ta.value.trim(); if (!text) { toast("Write a reply first."); return; }
    openReplyPreview({ rec, reply: r, text, resolve, onDone: async res => {
      ta.disabled = true; sendB.disabled = true; if (resB) resB.disabled = true;
      status.textContent = "Posted" + (res.resolved ? " and resolved" : "") + " at " + hm(new Date()) + ".";
      d.replies[r.id] = { text, posted_at: new Date().toISOString() };
      /* The queue reads the stored decisions, so it is told now and not when the save comes back: the card moves at once. */
      App.store.decisions[rec.n] = JSON.parse(JSON.stringify(d)); emit("store:decisions");
      try { await Dec.saveNow(rec.n); } catch (e) { toast("Posted, but the page couldn't record it: " + errOf(e).message); }
      setTimeout(() => refreshOne(rec.n), 2000);   // the card has already moved; GitHub is read again a little later, not in the same burst
    } });
  };
  const sendB = btn("btn primary", "Send reply", () => ask(false)), resB = conv || !r.threadId ? null : btn("btn", "Send and resolve", () => ask(true));
  const noB = btn("btn", "No reply needed", async () => {
    noB.disabled = true; d.replies[r.id] = Object.assign({}, d.replies[r.id], { dismissed_at: new Date().toISOString() });
    try { await Dec.saveNow(rec.n); toast("Cleared. " + prLabel(rec.n) + " no longer waits for a reply."); location.hash = "queue"; } catch (e) { noB.disabled = false; toast("Couldn't save: " + errOf(e).message); }
  });
  acts.append(sendB); if (resB) acts.append(resB); acts.append(noB);
  acts.append(extLink("btn quiet", "Open on GitHub ↗", r.url), status); acts.lastChild.previousSibling.style.textDecoration = "none";
  pb.append(dl, ta, acts); s.append(pb); return s;
}

function renderPR(n) {
  const wrap = el("div", "wrap pr"), rec = findOpen(n);
  const head = el("div", "prhead"), top = el("div", "top");
  const back = el("a", "back", "‹ Queue"); back.href = "#queue"; top.append(back, el("span", "key", prLabel(n)));
  if (!rec) {
    const closed = App.closed.find(c => sameKey(c.n, n));
    head.append(top); wrap.append(head);
    const msg = closed ? "This PR is closed. " : !App.loadedOnce && App.mcp ? "Loading this PR…" : "This PR is not in your queue. ";
    const note = el("div", "notice", msg);
    if (App.cfg.repo) { const a = extLink(null, "Open it on GitHub ↗", prUrl(n)); note.append(a); }
    wrap.append(note);
    return { node: wrap, busy: () => false };
  }
  const stacks = stackInfo(App.open), v = view(rec, stacks[rec.n]), state = reviewState(rec), rv = state.rv || App.store.reviews[rec.n] || null;
  const dec = Dec.get(rec.n, rv), st = { n: rec.n, rec, dec, findings: [], editing: 0, onChange() {} };
  if (v.stack) top.append(el("span", "stackpos", "Stack " + v.stack.i + "/" + v.stack.of));
  if (v.reason) top.append(el("span", "pill " + REASON[v.reason], v.reason));
  const open = extLink("btn sm quiet", "Open on GitHub ↗", rec.url); open.style.textDecoration = "none"; top.append(open);
  const meta = el("div", "meta"); for (const x of [sizeEl(rec), ciEl(rec), reviewersEl(rec, true)]) if (x) meta.append(x);
  if (v.group === "you" && v.waitMin != null) { const w = el("span", null, "Waiting for you " + span(v.waitMin)); if (v.sinceSource) w.dataset.tip = v.sinceSource; meta.append(w); }
  else if (rec.mine) meta.append(el("span", null, mineText(rec)));
  const htags = tagRow(rec), hj = jiraChip(rec); if (hj) htags.append(hj);
  head.append(top, htags, el("h2", null, rec.title), meta); wrap.append(head);
  const why = whyHere(v, rec); if (why) wrap.append(el("div", "notice", why));
  if (rec.err) wrap.append(el("div", "notice warn", "Couldn't refresh this PR just now. " + errorCopy(rec.err, App.cfg.connectors.github)));

  if (v.stack) {
    const sib = App.open.filter(x => stacks[x.n] && stacks[x.n].id === v.stack.id).sort((a, b) => stacks[a.n].i - stacks[b.n].i);
    const note = el("div", "notice"); note.append(document.createTextNode("Part " + v.stack.i + " of a stack of " + v.stack.of + ". "));
    sib.forEach((x, i) => { if (x.n === rec.n) note.append(el("b", null, prLabel(x.n))); else { const a = el("a", null, prLabel(x.n)); a.href = "#pr-" + slugOf(x.n); note.append(a); } if (i < sib.length - 1) note.append(document.createTextNode(" → ")); });
    wrap.append(note);
  }
  const main = el("div", "prmain"); wrap.append(main);

  /* replies come first when that is why the PR is here */
  const drafts = (rv && rv.reply_drafts) || [];
  const replyNodes = v.replies.map(r => replyPanel(st, r, drafts.find(x => x.comment_id === r.commentId)));
  if (v.reason === "Reply needed") replyNodes.forEach(x => main.append(x));

  if (state.state !== "ready" || !rv) {
    const p = panel("Prepared review"), pb = el("div", "pb"); pb.append(reviewStateEl(rec));
    const live = (state.state === "running" || state.state === "starting") && runSession(rec.n);
    if (live) { const a = extLink("btn sm", "Watch the run ↗", sessionUrl(live)); a.style.textDecoration = "none"; pb.firstChild.append(a); }
    if (state.state === "stale") pb.append(el("div", "notice warn", "The review below was prepared for commit " + String(rv.head_sha).slice(0, 7) + ". The PR is now at " + String(rec.sha).slice(0, 7) + ", so line numbers may have moved."));
    p.append(pb); main.append(p);
  }
  if (!rv) {
    const p = panel("What GitHub says"), pb = el("div", "pb"), g = el("div", "facts");
    const cell = (l, val) => { const c = el("div"); c.append(el("div", "lbl", l), el("div", null, val)); g.append(c); };
    cell("Author", rec.author); if (rec.add != null) cell("Size", "+" + rec.add + " −" + rec.del + " in " + rec.files + (rec.files === 1 ? " file" : " files"));
    cell("CI", rec.ci === "pass" ? "Passing" : rec.ci === "fail" ? "Failing" : rec.ci === "running" ? "Running" : "No checks");
    cell("Open threads", String(rec.openThreads || 0)); cell("Your last review", rec.mine ? mineText(rec) : "None yet"); if (rec.base) cell("Target branch", rec.base);
    pb.append(g); p.append(pb); main.append(p);
  } else {
    const b = rv.brief || {}, later = {};
    wrap.classList.add("wide"); wrap.style.maxWidth = "980px";
    const sg = suggestionOf(rv), sb = el("div", "sugg t-" + sg.tone);
    sb.append(el("div", "lbl", state.state === "ready" ? "The review suggests" : "The earlier review suggested"), el("div", "sv", sg.label));
    if (sg.reason) sb.append(el("p", null, sg.reason));
    sb.append(el("span", "asof", [rv.verdict_line, "reviewed " + agoText(rv.finished_at) + " at commit " + String(rv.head_sha).slice(0, 7), rv.read_minutes ? "about " + rv.read_minutes + " min to read" : "", rv.first_read && rv.first_read.blind !== false ? "code read before the description" : ""].filter(Boolean).join(" · ")));
    const sa = el("div", "sugg-acts"), sid = reviewSession(rec.n, rv);
    if (sid) { const chat = extLink("btn", "Chat with the reviewer ↗", sessionUrl(sid)); chat.style.textDecoration = "none"; chat.dataset.tip = "Opens the Claude session that prepared this review. Ask it anything. A finding it withdraws, rewords or adds shows up here."; sa.append(chat); }
    if (repoReviewable(rec.n)) sa.append(runButton(rec.n, "refresh", "Re-review now"));
    if (!sid) sa.append(el("span", "asof", "This review has no chat link yet. Re-review to get one."));
    if (sa.childNodes.length) sb.append(sa);
    main.append(sb);

    if (rv.since_last) {
      const sl = rv.since_last, mineC = sl.my_comments || [], s = panel("Since your last review", sl.last_review ? agoText(sl.last_review.at) : null, "s-since"), pb = el("div", "pb since"), g = el("div", "since-grid");
      const cell = (val, l) => { const c = el("div"); c.append(el("strong", null, val), el("span", "lbl", l)); g.append(c); };
      if (rec.newCommits) cell(rec.newCommits < 0 ? "?" : String(rec.newCommits), "new commits");
      cell(mineC.filter(m => m.state === "addressed").length + " of " + mineC.length, "of your comments addressed");
      pb.append(g);
      if ((sl.summary || []).length) { const ul = el("ul"); for (const t of sl.summary) ul.append(el("li", null, t)); pb.append(ul); }
      const TONE = { addressed: ["Addressed", "ok"], not_addressed: ["Not addressed", "bug"], unclear: ["Unclear", "muted"] }, list = el("div");
      for (const m of mineC) { const t = TONE[m.state] || TONE.unclear, r = el("div", "mine"), q = el("span", "q", "“" + cut(m.excerpt, 200) + "” "); q.append(extLink(null, "↗", m.url)); r.append(el("span", "pill p-" + t[1], t[0]), q, el("span", "a", m.note || "")); list.append(r); }
      pb.append(list); s.append(pb); main.append(s);
    }

    const w = panel("What this is", null, "s-what"), wb = el("div", "pb"), wg = el("div", "what"), leftc = el("div");
    leftc.style.cssText = "display:flex;flex-direction:column;gap:12px;min-width:0";
    const ol = el("ol"); for (const t of b.what || []) ol.append(el("li", null, t)); leftc.append(ol);
    if (b.before || b.after) { const ba = el("div", "ba"), b1 = el("div"), b2 = el("div", "after"); b1.append(el("div", "lbl", "Before"), el("div", null, b.before || "")); b2.append(el("div", "lbl", "After"), el("div", null, b.after || "")); ba.append(b1, b2); leftc.append(ba); }
    if (b.scenario) { const sc = el("div", "intent-box"); sc.append(el("div", "lbl", "Example"), el("div", null, b.scenario.case), el("div", "sc-ba", "Before: " + b.scenario.before), el("div", "sc-ba", "Now: " + b.scenario.after)); leftc.append(sc); }
    if (rv.ticket && rv.ticket.intent) { const ib = el("div", "intent-box"); ib.append(el("div", "lbl", "What the ticket asks for" + (rv.ticket.key ? " · " + rv.ticket.key : "")), el("div", null, rv.ticket.intent)); leftc.append(ib); }
    wg.append(leftc);
    if ((b.flow || []).length) wg.append(flowList(b.flow, b.flow_changed || [])); else wg.style.gridTemplateColumns = "minmax(0, 1fr)";
    wb.append(wg); w.append(wb); main.append(w);

    if (b.risk) {
      const r = panel("Risk", rv.first_read ? "The review's own reading of the code" : "From the PR description and the diff", "s-risk"), rb = el("div", "pb"), rg = el("div", "risk"), rc1 = el("div"), rc2 = el("div");
      rc1.append(el("div", "lbl", "Reversibility")); const cls = el("div"); cls.append(el("span", "pill p-accent", b.risk.reversibility || "not stated")); rc1.append(cls);
      if (b.risk.recovery) { const rp = el("p", null, b.risk.recovery); rp.style.marginTop = "6px"; rc1.append(rp); }
      rc2.append(el("div", "lbl", "What could break")); const ul = el("ul"); for (const x of b.risk.could_break || []) ul.append(el("li", null, x)); rc2.append(ul);
      rg.append(rc1, rc2); rb.append(rg); r.append(rb); later.risk = r;
    }

    const groups = rv.map || [], total = groups.reduce((s, g) => s + (g.files || []).length, 0);
    if (total) {
      const mp = panel("Reading map", total + (total === 1 ? " file" : " files") + " · suggested order", "s-map"), mb = el("div"); let ord = 0;
      for (const g of groups) {
        const box = el("div", "map-g"), gh2 = el("div", "map-gh"); gh2.append(el("b", null, GROUPS[g.group] || g.group), el("span", null, g.note || "")); box.append(gh2);
        for (const f of g.files || []) { ord++; const row = el("div", "file"), sz = el("span", "sz"); sz.append(el("span", "plus", "+" + (f.additions || 0)), document.createTextNode(" "), el("span", "minus", "−" + (f.deletions || 0))); row.append(el("span", "ord", String(ord)), fileLink(rec, f.path), sz, el("span", "why", f.note || "")); box.append(row); }
        mb.append(box);
      }
      mp.append(mb); later.map = mp;
    }

    const fcount = el("span", "asof"), fp = panel("Findings", fcount, "s-findings"), fb = el("div");
    for (const f of rv.findings || []) fb.append(findingEl(f, st));
    if (!(rv.findings || []).length) fb.append(el("div", "pb", "The review found nothing to raise."));
    if (rv.overflow) fb.append(el("div", "notice warn", rv.overflow + (rv.overflow === 1 ? " more finding was" : " more findings were") + " left out because the list is full. The most severe are shown."));
    fp.append(fb);
    if ((rv.known_risks || []).length) {
      const kb = el("div", "pb checked"), ul = el("ul"); kb.id = "s-known";
      for (const k of rv.known_risks) ul.append(el("li", null, k.risk + " Here: " + (k.here || "not placed") + ". Existing code that does the same: " + k.precedent + "." + (k.raised_by ? " Raised by " + k.raised_by + "." : "")));
      kb.append(el("div", "lbl", "Known risks: this PR carries them the way existing code already does"), ul); fp.append(kb);
    }
    if ((rv.checked || []).length) { const cb = el("div", "pb checked"), ul = el("ul"); for (const t of rv.checked) ul.append(el("li", null, t)); cb.append(el("div", "lbl", "Checked and fine"), ul); fp.append(cb); }
    main.append(fp); st.fcount = fcount;

    if ((rv.others || []).length) {
      const STANCE = { agree: ["The review agrees", "bug"], unsure: ["Not settled", "check"], valid_not_this_pr: ["Right, and existing code does the same", "check"], disagree: ["The review disagrees", "muted"], fixed: ["Already fixed", "ok"], no_claim: ["Nothing about the code", "muted"] }, RANK = { agree: 0, unsure: 1, valid_not_this_pr: 2, disagree: 3, fixed: 4, no_claim: 5 };
      const judged = rv.others.some(o => o.stance), open = rv.others.filter(o => o.resolved !== true), agreed = open.filter(o => o.stance === "agree").length;
      const rows = rv.others.slice().sort((x, y) => (x.resolved === true) - (y.resolved === true) || (RANK[x.stance] == null ? 9 : RANK[x.stance]) - (RANK[y.stance] == null ? 9 : RANK[y.stance]));
      const op = panel("What others said", judged ? open.length + " open · the review agrees with " + agreed : "Existing threads", "s-others"), ob = el("div", "others");
      for (const o of rows) {
        const row = el("div", "o-row" + (o.resolved === true ? " done" : "")), wh = el("div", "who"); wh.append(document.createTextNode(o.bot ? botName(o.by) : o.by), el("span", "pill " + (o.bot ? "p-muted" : "p-purple"), o.bot ? "bot" : "person"));
        const ws = el("div", "what-s"); if (o.path) ws.append(el("b", null, o.path.split("/").pop() + (o.line ? ":" + o.line : "") + ". ")); else if (o.where === "review" || o.where === "conversation") ws.append(el("b", null, (o.where === "review" ? "Review summary" : "Conversation") + ". "));
        ws.append(document.createTextNode(cut(o.excerpt, 260) + (o.replies ? " (" + o.replies + (o.replies === 1 ? " reply) " : " replies) ") : " ")), extLink(null, "↗", o.url));
        if (o.stance || o.resolved === true) {
          const sn = el("div", "o-stance"), s = STANCE[o.stance];
          if (o.resolved === true) sn.append(el("span", "pill p-muted", "Resolved"));
          if (s) sn.append(el("span", "pill p-" + s[1], s[0]), el("span", null, (o.note || "") + (o.confirmed_in ? " (" + o.confirmed_in + ")" : "")));
          const link = o.finding && toFinding(st, o.finding, rv); if (link) sn.append(link);
          ws.append(sn);
        }
        row.append(wh, ws); ob.append(row);
      }
      op.append(ob);
      /* Once the review has taken a position on the open comments, they are part of the review and sit with the findings. */
      if (judged && open.length) main.append(op); else later.others = op;
    }
    const dp = descriptionPanel(rv, st); if (dp) { if ((rv.description.checks || []).length) main.append(dp); else later.desc = dp; }
    const fr = firstReadPanel(rv, st); if (fr) later.first = fr;
    for (const k of ["map", "others", "desc", "risk", "first"]) if (later[k]) main.append(fold(later[k], k));
  }
  if (v.reason !== "Reply needed") replyNodes.forEach(x => main.append(x));

  /* verdict bar: built once and updated in place, so typing is never interrupted */
  let bar = null, ro = null;
  if (rec.state === "open" && !isMe(rec.author) && !rec.partial) {
    bar = el("div", "vbar"); const inner = el("div", "vbar-in"); bar.append(inner);
    ro = new ResizeObserver(() => document.documentElement.style.setProperty("--vb", bar.offsetHeight + "px")); ro.observe(bar);
    const kept = () => st.findings.filter(x => x.keep()), stale = state.state === "stale";
    const showSent = () => {
      const p = dec.posted, state2 = el("span", "state"); bar.classList.add("sent");
      state2.append(el("b", null, "Posted. "), document.createTextNode(EVENTS[p.event] + " with " + p.comments + (p.comments === 1 ? " comment" : " comments") + " at " + hm(p.at) + "."));
      if (p.slack && p.slack.ok) state2.append(document.createTextNode(" " + p.slack.name + " was told on Slack."));
      else if (p.slack) {
        const again = btn("btn sm", "Send the DM now", async () => {
          again.disabled = true; const r = await Slack.send({ id: p.slack.to, name: p.slack.name }, p.slack.text);
          dec.posted = Object.assign({}, p, { slack: r }); Dec.save(rec.n); showSent(); toast(r.ok ? r.name + " was told on Slack." : "Still couldn't send: " + r.error);
        });
        state2.append(document.createTextNode(" The Slack DM to " + p.slack.name + " was not sent. " + cut(p.slack.error, 140) + " "), again);
      }
      const bk = el("a", "btn", "Back to queue"); bk.href = "#queue"; bk.style.textDecoration = "none";
      inner.replaceChildren(state2, bk, btn("btn quiet", "Post another review", () => { dec.posted = null; dec.verdict = null; dec.summary = ""; Dec.save(rec.n); bar.classList.remove("sent"); build(); }));
    };
    const build = () => {
      const seg = el("div", "seg"); seg.setAttribute("role", "group"); seg.setAttribute("aria-label", "Verdict");
      const vb = {}, V = [["APPROVE", "Approve", ""], ["COMMENT", "Comment", ""], ["REQUEST_CHANGES", "Request changes", "rc"]];
      for (const [key, label, cls] of V) { const b2 = btn(cls, label, () => { dec.verdict = key; Dec.save(rec.n); paint(); }); vb[key] = b2; seg.append(b2); }
      const sum = el("input"); sum.type = "text"; sum.id = "summary-" + rec.n; sum.placeholder = "Summary"; sum.setAttribute("aria-label", "Review summary"); sum.value = dec.summary || ""; sum.maxLength = 2000;
      sum.onfocus = () => { st.editing++; }; sum.onblur = () => { st.editing = Math.max(0, st.editing - 1); };
      const SUG = "Approved with small comments.";
      const sug = btn("chip", "Use “" + SUG + "”", () => { sum.value = SUG; dec.summary = SUG; Dec.save(rec.n); sug.hidden = true; sum.focus(); });
      sum.oninput = () => { dec.summary = sum.value; Dec.save(rec.n); sug.hidden = !(dec.verdict === "APPROVE" && !sum.value.trim()); };
      const keptEl = el("span", "kept"), hint = el("span", "vhint", "Choose a verdict to continue." + (rv && state.state === "ready" ? " The review suggests: " + suggestionOf(rv).label + "." : ""));
      const prev = btn("btn primary", "Preview", () => {
        if (st.editing && document.activeElement && document.activeElement.blur) document.activeElement.blur();
        const all = kept().map(x => ({ id: x.f.id, general: !!x.f.general, path: x.f.path, line: x.f.line, start_line: x.f.start_line, text: x.text().trim() })).filter(x => x.text);
        const k = all.filter(x => !x.general), general = all.filter(x => x.general).map(x => x.text);
        openReviewPreview({ rec, event: dec.verdict, summary: sum.value, kept: k, general, dropped: st.findings.length - all.length, stale, onDone: async res => {
          dec.posted = res; try { await Dec.saveNow(rec.n); } catch (e) { toast("Posted, but the page couldn't record it: " + errOf(e).message); }
          showSent(); toast("Posted to GitHub." + (res.slack ? res.slack.ok ? " " + res.slack.name + " was told on Slack." : " The Slack DM was not sent." : ""));
        } });
      });
      inner.replaceChildren(seg, sum, sug, keptEl, hint, prev);
      function paint() {
        for (const k in vb) vb[k].setAttribute("aria-pressed", String(dec.verdict === k));
        prev.disabled = !dec.verdict || !App.mcp; hint.hidden = !!dec.verdict; sug.hidden = !(dec.verdict === "APPROVE" && !sum.value.trim());
        const nk = kept().length; keptEl.replaceChildren(el("b", null, String(nk)), document.createTextNode(nk === 1 ? " comment" : " comments"));
        if (st.fcount) { const wd = st.findings.filter(x => x.f.status === "withdrawn").length; st.fcount.textContent = nk + " of " + st.findings.length + " will be posted" + (wd ? " · " + wd + " withdrawn" : ""); }
      }
      st.onChange = paint; paint();
    };
    if (dec.posted && dec.posted.head_sha === rec.sha) showSent(); else build();
  }
  if (!bar && st.fcount) st.fcount.textContent = st.findings.length + (st.findings.length === 1 ? " finding" : " findings");
  return { node: wrap, bar, cleanup: () => { if (ro) ro.disconnect(); }, busy: () => st.editing > 0 || !$("modal").hidden };
}
