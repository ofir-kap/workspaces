"use strict";
/* The queue: three columns that mirror GitHub state, plus a collapsed Done section. Cards are never draggable. */
const COLS = [
  ["you", "Waiting for you", "Replies and re-requests first, then new requests by waiting time."],
  ["author", "Reviewed, waiting on author", "You commented or asked for changes."],
  ["approved", "Approved", "Flags any change after your approval, and PRs merged without you."],
];
const RV = { ok: ["✓", "ok", "approved"], no: ["✕", "no", "requested changes"], cm: ["●", "cm", "commented"], wait: ["○", "", "not reviewed yet"] };
const REASON = { "New": "p-accent", "Re-requested": "p-run", "Reply needed": "p-purple", "Changed after approval": "p-check", "Changed since your review": "p-check", "Added by you": "p-muted" };
const AV = ["var(--accent)", "var(--st-progress-fg)", "var(--st-review-fg)", "var(--st-done-fg)", "var(--warn-fg)"];
const ui = { doneOpen: false, col: "you" };

function ciEl(rec) {
  if (rec.ci === "none" || !rec.ci) return null;
  const c = el("span", "ci " + rec.ci); c.append(el("i"), document.createTextNode(rec.ci === "pass" ? "CI passing" : rec.ci === "fail" ? "CI failing" : "CI running")); return c;
}
function sizeEl(rec) {
  if (rec.add == null) return null;
  const s = el("span", "mono"); s.append(el("span", "plus", "+" + rec.add), document.createTextNode(" "), el("span", "minus", "−" + rec.del), document.createTextNode(" · " + rec.files + (rec.files === 1 ? " file" : " files"))); return s;
}
function jiraChip(rec) {
  const key = jiraKeyOf(rec.title); if (!key || !App.cfg.jiraSite) return null;
  const a = extLink("t-jira", key + " ↗", "https://" + App.cfg.jiraSite + "/browse/" + key), t = App.jira[key];
  if (t && t.epic) a.dataset.tip = "Epic: " + t.epic;
  a.setAttribute("aria-label", key + (t && t.epic ? ", epic " + t.epic : "") + ", opens Jira");
  return a;
}
function tagRow(rec) {
  const t = el("div", "tags"), who = rec.author || "?";
  const a = el("span", "tag t-author"), av = el("i", null, who[0].toUpperCase());
  av.style.background = AV[[...who].reduce((s, c) => s + c.charCodeAt(0), 0) % AV.length]; av.setAttribute("aria-hidden", "true");
  a.append(av, document.createTextNode(who)); t.append(a);
  if (isExt(rec.n)) { const rt = el("span", "tag t-type", refOf(rec.n).repo); rt.dataset.tip = refOf(rec.n).owner + "/" + refOf(rec.n).repo; t.append(rt); }
  const key = jiraKeyOf(rec.title), tk = key && App.jira[key];
  if (tk && tk.area) { const s = el("span", "tag t-area", tk.area); if (tk.kind === "squad") s.dataset.tip = "Squad. This ticket has no product set."; t.append(s); }
  const type = typeOf(rec.title); if (type) t.append(el("span", "tag t-type", type));
  const labels = rec.labels || [];
  if (labels.includes("migrations")) t.append(el("span", "tag t-flag", "migration"));
  if (labels.includes("refactor-bot") || labels.includes("ai-generated")) t.append(el("span", "tag t-flag bot", "bot-written"));
  if (rec.draft) t.append(el("span", "tag t-type", "draft"));
  return t;
}
function reviewersEl(rec, full) {
  const wrap = el("span", "rv");
  const part = (label, list) => {
    if (!list || !list.length) return;
    const g = el("span", "who");
    if (full) {
      g.append(document.createTextNode(label + " "));
      list.forEach(([name, s], i) => { const r = RV[s], x = el("span", r[1], r[0] + " " + (isMe(name) ? "you" : name)); x.dataset.tip = (isMe(name) ? "You" : name) + " " + r[2]; g.append(x); if (i < list.length - 1) g.append(document.createTextNode("  ")); });
    } else {
      const ok = list.filter(x => x[1] === "ok").length, no = list.filter(x => x[1] === "no").length;
      g.append(document.createTextNode(label + " "), el("span", ok === list.length ? "ok" : "", ok + "/" + list.length + (ok === list.length ? " ✓" : " approved")));
      if (no) g.append(document.createTextNode(" "), el("span", "no", no + " ✕"));
      g.dataset.tip = list.map(([n, s]) => (isMe(n) ? "You" : n) + " " + RV[s][2]).join("\n");
    }
    wrap.append(g);
  };
  part("People", rec.humans); part("Bots", rec.bots);
  return wrap;
}
function reviewStateEl(rec) {
  const box = el("div", "r-state"), s = reviewState(rec);
  if (s.state === "ready") {
    const sg = suggestionOf(s.rv);
    box.append(el("span", "pill p-" + sg.tone, "Suggests: " + sg.label), el("span", "sub", s.rv.verdict_line || ""));
    if (s.rv.read_minutes) box.append(el("span", "sub", "About " + s.rv.read_minutes + " min to read"));
  } else if (s.state === "running" || s.state === "starting") {
    const p = el("span", "pill p-run"); p.append(el("span", "dotspin"), document.createTextNode(s.state === "running" ? "Review in progress" : "Starting a review"));
    box.append(p, el("span", "sub", "Started " + hm(s.at) + ". Takes a minute or two."));
  } else if (s.state === "stale") {
    box.append(el("span", "pill p-muted", "Out of date"), el("span", "sub", "Prepared for an earlier commit"));
    if (s.rv.verdict_line) box.append(el("span", "sub", "Earlier: " + s.rv.verdict_line));
    box.append(runButton(rec.n, "refresh", "Re-review"));
  } else if (s.state === "unsupported") {
    const f = refOf(rec.n);
    box.append(el("span", "pill p-muted", "No prepared review"), el("span", "sub", f.owner + "/" + f.repo + " is not attached to the reviewer task, so it cannot be read there."));
  } else if (s.state === "failed") {
    box.append(el("span", "pill p-bug", "Review failed"), el("span", "sub", cut(s.note, 120)), runButton(rec.n, "review", "Run now"));
  } else {
    box.append(el("span", "pill p-muted", "No review yet"), runButton(rec.n, "review", "Run now"));
  }
  return box;
}
function mineText(rec) {
  if (!rec.mine) return "";
  const what = rec.mine.state === "APPROVED" ? "You approved" : rec.mine.state === "CHANGES_REQUESTED" ? "You requested changes" : "You commented";
  return what + " " + agoText(rec.mine.decided_at || rec.mine.at);
}
function changedText(rec) {
  if (!rec.mine || !rec.newCommits) return null;
  const tail = rec.mine.state === "APPROVED" ? " after your approval" : " since your review";
  return rec.newCommits < 0 ? "Changed" + tail : rec.newCommits + (rec.newCommits === 1 ? " new commit" : " new commits") + tail;
}
function cardEl(v) {
  const rec = v.rec, c = el("article", "card" + (rec.err ? " err" : "")); c.dataset.n = rec.n;
  const id = el("div", "c-id");
  if (v.stack) id.append(el("span", "stackpos", v.stack.i + "/" + v.stack.of));
  const k = el("a", "key", prLabel(rec.n)); k.href = "#pr-" + slugOf(rec.n); k.tabIndex = -1; k.setAttribute("aria-hidden", "true"); id.append(k);
  const jc = jiraChip(rec); if (jc) id.append(jc);
  if (v.group === "you" && v.reason) id.append(el("span", "pill " + REASON[v.reason], v.reason));
  if (v.group === "you" && v.reason !== "Reply needed" && v.replies.length) id.append(el("span", "pill p-purple", "Reply needed"));
  if (v.reason === "Reply needed") id.append(el("span", "sub", rec.mine ? mineText(rec).charAt(0).toLowerCase() + mineText(rec).slice(1) : "you are not a reviewer"));
  const t = el("a", "c-title", rec.title); t.href = "#pr-" + slugOf(rec.n);
  const meta = el("div", "c-meta"); for (const x of [sizeEl(rec), ciEl(rec), reviewersEl(rec, false)]) if (x) meta.append(x);

  let state;
  if (v.reason === "Reply needed") {
    const r = v.replies[0], rv = App.store.reviews[rec.n], draft = rv && (rv.reply_drafts || []).some(d => d.comment_id === r.commentId);
    state = el("div", "r-state");
    state.append(el("span", "excerpt", r.from + ": “" + cut(r.excerpt, 140) + "”"), el("span", "pill " + (draft ? "p-ok" : "p-muted"), draft ? "Draft answer ready" : "No draft yet"));
    if (v.replies.length > 1) state.append(el("span", "sub", "and " + (v.replies.length - 1) + " more"));
  } else if (v.group === "you") {
    state = reviewStateEl(rec);
    if (v.reason === "Added by you") state.append(btn("btn sm quiet", "Remove", async e => { e.stopPropagation(); try { await removeAdded(rec.n); toast(prLabel(rec.n) + " removed from your desk"); } catch (err) { toast("Couldn't remove it: " + errOf(err).message); } }));
  }
  else {
    state = el("div", "r-state"); state.append(el("span", "verdict", mineText(rec)));
    const ch = changedText(rec);
    if (ch) state.append(el("span", "pill p-check", ch), runButton(rec.n, "refresh", "Re-review"));
    else state.append(el("span", "sub", v.group === "approved" ? "No changes since your approval" : "No new commits since"));
  }
  const foot = el("div", "c-foot"); foot.append(state);
  if (v.waitMin != null) {
    const age = el("div", "c-age" + (v.group === "you" && v.waitMin > 2 * 1440 ? " long" : ""));
    age.append(el("b", null, span(v.waitMin)), document.createTextNode(v.group === "you" ? "waiting for you" : v.group === "author" ? "with author" : "since approval"));
    if (v.sinceSource) age.dataset.tip = v.sinceSource;
    foot.append(age);
  }
  c.append(tagRow(rec), id, t, meta);
  if (rec.err) c.append(el("div", "c-err", "Couldn't refresh this PR: " + errorCopy(rec.err, App.cfg.connectors.github) + (rec.partial ? " Some details are missing; it is retried at the next refresh." : " Showing what was loaded before.")));
  c.append(foot);
  c.addEventListener("click", e => { if (e.target.closest("a, button, [data-tip]")) return; location.hash = "pr-" + slugOf(rec.n); });
  return c;
}
function closedCard(it) {
  const c = el("article", "card"), id = el("div", "c-id");
  id.append(extLink("key", prLabel(it.n) + " ↗", it.url)); const jc = jiraChip(it); if (jc) id.append(jc);
  const state = el("div", "r-state");
  if (it.kind === "mw" && !(App.store.prs[it.n] && App.store.prs[it.n].acked)) {
    state.append(el("span", "pill p-check", "Merged without you"), el("span", "sub", "Merged " + agoText(it.merged_at || it.closed_at || it.updated_at) + ". Your review was requested."));
    const ack = btn("btn sm", "Ack", async e => { e.stopPropagation(); ack.disabled = true; try { await patchPrState(it.n, { acked: true, acked_at: new Date().toISOString() }); toast(prLabel(it.n) + " moved to Done"); emit("store:prs"); } catch (err) { ack.disabled = false; toast("Couldn't save: " + errOf(err).message); } });
    state.append(ack);
  } else {
    const merged = !!it.merged_at;
    state.append(el("span", "pill " + (merged ? "p-ok" : "p-muted"), merged ? "Merged" : "Closed"), el("span", "sub", agoText(it.merged_at || it.closed_at || it.updated_at) + (it.kind === "mw" ? " · merged without you · acknowledged" : " · you reviewed it")));
  }
  const title = extLink("c-title", it.title, it.url), foot = el("div", "c-foot"); foot.append(state);
  c.append(tagRow(it), id, title, foot); c.style.cursor = "default";
  return c;
}
/* Column order: replies and re-requests first, then new requests, longest wait first. A stack moves as one unit. */
function units(list, key) {
  const out = [], seen = new Set();
  for (const v of list) {
    if (seen.has(v.rec.n)) continue;
    const members = v.stack ? list.filter(x => x.stack && x.stack.id === v.stack.id).sort((a, b) => a.stack.i - b.stack.i) : [v];
    members.forEach(x => seen.add(x.rec.n)); out.push(members);
  }
  const wait = u => Math.max(...u.map(x => x.waitMin || 0));
  if (key === "you") { const prio = u => Math.min(...u.map(x => x.reason === "New" ? 1 : 0)); out.sort((a, b) => prio(a) - prio(b) || wait(b) - wait(a)); }
  else out.sort((a, b) => wait(a) - wait(b));
  return out;
}
function banners() {
  const out = [], C = App.cfg.connectors;
  const add = (text, bad) => { const b = el("div", "banner" + (bad ? " bad" : "")); b.append(el("span", null, text)); out.push(b); };
  if (!window.claude || (App.booted && !App.mcp)) add("This page loads your queue through your connectors, which are not available in this view. Open it in claude.ai.", true);
  if (App.booted && !App.db) add("The page's store is not available in this view, so prepared reviews and your decisions are not shown.", true);
  if (App.errors.github) add(errorCopy(App.errors.github, C.github), true);
  else { const e = ["req", "rev", "men", "mw", "done"].map(k => App.errors["gh:" + k]).find(Boolean); if (e) add(errorCopy(e, C.github) + (App.at ? " Showing data from " + hm(App.at) + "." : "")); }
  if (App.errors.jira && AUTHZ.concat("approval_required").includes(App.errors.jira.code)) add("Area tags are missing: " + errorCopy(App.errors.jira, "Jira"));
  if (App.storeErr) add("The page's store reported a problem: " + App.storeErr.message);
  return out;
}
function renderQueue() {
  const wrap = el("div", "wrap"), { views, mw, done } = boardData();
  const head = el("div", "head"), left = el("div"), mine = views.filter(v => v.group === "you");
  const mins = mine.reduce((s, v) => { const st = reviewState(v.rec); return s + (st.state === "ready" ? st.rv.read_minutes || 0 : 0); }, 0);
  left.append(el("h2", null, "Your review queue"));
  const m = el("div", "meta");
  m.append(el("span", null, mine.length + " waiting for you"), el("span", null, mine.filter(v => v.replies.length).length + " need a reply"));
  if (mins) m.append(el("span", null, "about " + mins + " min of reading prepared"));
  left.append(m);
  const fresh = App.loading && !App.at ? "Loading from GitHub…" : App.at ? "GitHub · as of " + hm(App.at) + (App.loading ? " · refreshing…" : " · refreshes every " + App.cfg.refreshMinutes + " min") : "Not loaded yet";
  const right = el("div", "head-r"), form = el("form", "addpr"), inp = el("input"), go = btn("btn sm", "Add");
  form.autocomplete = "off"; inp.id = "addpr"; inp.placeholder = "Add a PR: number, or link from any repo"; inp.setAttribute("aria-label", "Add a PR by number or GitHub link"); inp.value = ui.addDraft || "";
  inp.oninput = () => { ui.addDraft = inp.value; }; inp.onfocus = () => { ui.typing = true; }; inp.onblur = () => { ui.typing = false; };
  go.type = "submit"; form.append(inp, go);
  form.onsubmit = async e => {
    e.preventDefault(); if (go.disabled || !inp.value.trim()) return;
    go.disabled = true; go.textContent = "Adding…";
    try { const r = await addPr(inp.value); ui.addDraft = ""; inp.value = ""; ui.typing = false; inp.blur(); toast(r.already ? prLabel(r.n) + " is already on your desk." : prLabel(r.n) + " added. A review is being prepared."); }
    catch (err) { toast(errOf(err).code === "input" ? errOf(err).message : "Couldn't add it: " + errorCopy(errOf(err), App.cfg.connectors.github)); }
    go.disabled = false; go.textContent = "Add";
  };
  right.append(form, el("span", "asof", fresh));
  head.append(left, right);
  wrap.append(head, ...banners());

  const jump = el("div", "jump"), board = el("div", "board"), colEls = {}, chips = {};
  const pick = key => { ui.col = key; for (const k in colEls) { colEls[k].classList.toggle("active", k === key); chips[k].setAttribute("aria-pressed", String(k === key)); } };
  const firstLoad = !App.loadedOnce && !App.at && !!App.mcp;
  for (const [key, name, hint] of COLS) {
    const list = views.filter(v => v.group === key), extra = key === "approved" ? mw : [], total = list.length + extra.length;
    const chip = btn("chip", null, () => pick(key)); chip.append(document.createTextNode(name + " "), el("b", null, String(total))); chip.setAttribute("aria-pressed", String(ui.col === key)); chips[key] = chip; jump.append(chip);
    const col = el("section", "col " + key + (ui.col === key ? " active" : "")); col.id = "col-" + key; col.setAttribute("aria-label", name); colEls[key] = col;
    const h = el("div", "col-h"); h.append(el("h3", null, name), el("span", "n", String(total)), el("span", "hint", hint)); col.append(h);
    for (const it of extra) col.append(closedCard(it));
    if (!total) col.append(el("div", "empty", firstLoad ? "Loading…" : key === "you" ? "Nothing is waiting for you." : "Nothing here."));
    for (const u of units(list, key)) {
      if (u.length > 1) {
        const g = el("div", "stackgrp"), gh = el("div", "stackgrp-h");
        const ready = u.filter(x => reviewState(x.rec).state === "ready"), smins = ready.reduce((s, x) => s + (reviewState(x.rec).rv.read_minutes || 0), 0);
        gh.append(el("b", null, "Stack of " + u[0].stack.of), document.createTextNode(" · review in order" + (key === "you" ? " · " + ready.length + " of " + u.length + " reviews ready" + (smins ? " · about " + smins + " min" : "") : "")));
        g.append(gh); u.forEach((x, i) => { if (i) g.append(el("div", "link")); g.append(cardEl(x)); }); col.append(g);
      } else col.append(cardEl(u[0]));
    }
    board.append(col);
  }
  const dchip = btn("chip", null, () => { ui.doneOpen = true; route(); const t = $("g-done"); if (t) t.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }); });
  dchip.append(document.createTextNode("Done "), el("b", null, String(done.length))); jump.append(dchip);
  const sec = el("section", "panel" + (ui.doneOpen ? "" : " collapsed")); sec.id = "g-done"; sec.style.scrollMarginTop = "76px";
  const ph = el("div", "ph"), tg = btn("g-toggle", null, () => { ui.doneOpen = !ui.doneOpen; route(); });
  tg.setAttribute("aria-expanded", String(ui.doneOpen));
  tg.append(el("span", "chev", "▾"), el("h3", null, "Done"), el("span", "count", String(done.length)));
  ph.append(tg, el("span", "g-hint", "Merged and closed in the last 7 days.")); sec.append(ph);
  if (ui.doneOpen) { const g = el("div", "done-grid"); if (!done.length) g.append(el("div", "empty", "Nothing closed in the last 7 days.")); for (const it of done) g.append(closedCard(it)); sec.append(g); }
  wrap.append(jump, board, sec);
  return wrap;
}
