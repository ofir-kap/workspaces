const Prep = (() => {
  const S = {};
  let version = 0, drawn = null, col = null, editing = false;
  const bump = () => { version++; };
  const TAGS = { slack: "Slack", jira: "Jira", mine: "Your note", last: "Last 1:1" };
  const SUMMARY_RE = /^\**\s*1:1 summary/i;
  const st = pid => (S[pid] = S[pid] || { doc: null, busy: null, error: null, preview: false, sending: false, sent: null, confirmClose: false });
  const fmtDate = d => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  const shortDate = d => d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

  function attach(c) {
    col = c;
    for (const p of App.config.people.filter(x => x.oneOnOneChannel)) {
      c.doc("prep_" + p.id).onSnapshot(snap => { st(p.id).doc = snap.exists ? snap.data() : null; bump(); People.refresh(); }, () => {});
    }
  }

  const persists = {};
  function save(pid, doc, label = "1:1 prep changed") {
    const s = st(pid);
    const prev = s.doc;
    if (doc) doc.rev = newRev();
    s.doc = doc; bump();
    if (label) setUndo(label, async () => {
      if ((st(pid).doc?.rev ?? null) !== (doc?.rev ?? null)) return false;
      save(pid, prev ? structuredClone(prev) : null, null); People.refresh();
    });
    else if (App.undo?.label?.startsWith("1:1")) clearUndo();
    if (!col) { s.error = "The prep can't be saved in this view. Open the page signed in to claude.ai."; return; }
    persists[pid] = persists[pid] || persister("prep_" + pid, msg => { if (msg) { s.error = msg; bump(); People.refresh(); } });
    persists[pid](doc);
  }

  const FOOTER_RE = /^[\s_*]*sent using[\s_*]*runlayer[\s_*.]*$/gim;
  function cleanText(t) {
    const names = Object.fromEntries(App.config.people.filter(p => p.slackId).map(p => [p.slackId, p.name.replace(" (me)", "")]));
    return t.replace(FOOTER_RE, "").replace(/<@([A-Z0-9]+)(?:\|([^>]+))?>/g, (_, id, name) => name || names[id] || id)
      .replace(/<#[A-Z0-9]+\|([^>]*)>/g, "#$1").replace(/<!(here|channel|everyone)[^>]*>/g, "@$1")
      .replace(/<(https?:[^|>]+)(?:\|([^>]+))?>/g, (_, url, label) => {
        const key = url.match(/\/browse\/([A-Z]+-\d+)/i)?.[1].toUpperCase();
        if (key) return !label || label.toUpperCase() === key ? key : label.toUpperCase().includes(key) ? label : `${key} ${label}`;
        const bare = u => u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
        return label && bare(label) !== bare(url) ? `${label} (${url})` : url;
      })
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\n{3,}/g, "\n\n").trim();
  }

  function parseMessages(text) {
    const out = [];
    const blocks = String(text).replace(/^Channel:[^\n]*\n\n/, "").split(/\n\n(?=[^\n]+ <[^>\s]+@[^>\s]+>: )/);
    for (const b of blocks) {
      let name, email, body, day, time, m;
      if ((m = b.match(/^([^\n]+?) <([^>\s]+@[^>\s]+)>: ([\s\S]*?)\s*\[(\d{4}-\d\d-\d\d) (\d\d:\d\d)(?::\d\d)?[^\]]*\]\s*$/))) [, name, email, body, day, time] = m;
      else if ((m = b.match(/^([^\n]+?) <([^>\s]+@[^>\s]+)>: \[(\d{4}-\d\d-\d\d) (\d\d:\d\d)(?::\d\d)?[^\]]*\]\s*\n([\s\S]*)$/))) { [, name, email, day, time, body] = m; body = body.replace(/^> ?/gm, ""); }
      else continue;
      const clean = cleanText(body);
      if (clean && !/^\S.* has (joined|left) the channel$/.test(clean)) out.push({ name: name.trim(), email: email.toLowerCase(), text: clean, at: new Date(`${day}T${time}:00`) });
    }
    return out;
  }

  async function readSince(channel) {
    const server = App.config.connectors.slack, after = [];
    let cursor;
    for (let page = 0; page < 5; page++) {
      const input = { channel_id: channel, limit: 100, response_format: "concise" };
      if (cursor) input.cursor = cursor;
      const res = await call(server, "slack_read_channel", input);
      const text = typeof res === "string" ? res : res?.messages || "";
      for (const m of parseMessages(text)) {
        if (SUMMARY_RE.test(m.text)) return { summary: m, after };
        after.push(m);
      }
      const pg = typeof res === "string" ? res : res?.pagination_info || "";
      const cur = String(pg).match(/cursor:\s*`([^`]+)`/);
      if (!cur) break;
      cursor = cur[1];
    }
    return { summary: null, after };
  }

  function offTrack(p) {
    const issues = App.state.jira.issues.filter(i => i.assignee === p.jiraAccountId);
    const done = App.config.clock.stopStatuses.map(s => s.toLowerCase());
    const out = [];
    for (const i of issues) {
      if (done.includes(String(i.status).toLowerCase())) continue;
      const reasons = [];
      const c = i.clock && !i.clock.error ? i.clock : null;
      if (c && !c.end && i.estH) {
        const days = workDaysBetween(c.start, new Date());
        if (days * App.config.clock.hoursPerDay > i.estH * App.config.clock.yellowOver) reasons.push(`in progress ${Math.round(days * 2) / 2}d vs ${Math.round(i.estH / App.config.clock.hoursPerDay * 2) / 2}d estimate`);
      }
      const sp = typeof Sprint !== "undefined" ? Sprint.lateness(i.key) : null;
      if (sp?.lateStart) reasons.push(`planned to start ${sp.plannedStart}, still in ${i.status}`);
      if (sp?.lateEnd) reasons.push(`planned to be deployed by ${sp.plannedEnd}, still ${i.status}`);
      if (sp?.unplaced && App.config.clock.notStartedStatuses.some(s => s.toLowerCase() === String(i.status).toLowerCase())) reasons.push(`not started and not scheduled in Sprint plan`);
      if (reasons.length) out.push({ key: i.key, text: i.summary, why: reasons.join("; "), tag: "jira" });
    }
    return out;
  }

  function myNotes(p) {
    const items = App.state.notes.items.filter(n => !n.checkedAt);
    const tops = topsFor(p.id).filter(n => !n.checkedAt).sort((a, b) => a.createdAt - b.createdAt);
    const out = [];
    for (const t of tops) {
      const pre = parentPrefix(t, p.id);
      out.push({ text: pre ? `${pre} \u2013 ${t.text}` : t.text, tag: "mine", noteId: t.id, checked: false });
      if (t.parentId) continue;
      for (const k of items.filter(n => n.parentId === t.id).sort((a, b) => a.createdAt - b.createdAt)) out.push({ text: "↳ " + k.text, tag: "mine", noteId: k.id, checked: false });
    }
    return out;
  }

  async function generate(p) {
    const s = st(p.id);
    if (s.busy) return;
    s.error = null; s.sent = null; s.preview = false; s.confirmClose = false;
    s.busy = "Reading the 1:1 Slack channel…"; bump(); People.refresh();
    try {
      const { summary, after } = await readSince(p.oneOnOneChannel);
      s.busy = "Checking Jira and your notes…"; bump(); People.refresh();
      const lastItems = summary ? summary.text.split("\n").slice(1).map(l => l.replace(/^\s*(?:[-•*◦]|\d+[.)])\s*/, "").trim()).filter(Boolean).map(t => ({ text: t, tag: "last" })) : [];
      const slack = after.slice().reverse().map(m => ({ text: m.text, when: `${m.name.split(" ")[0]} · ${shortDate(m.at)}`, tag: "slack" }));
      const prev = s.doc;
      save(p.id, {
        generatedAt: Date.now(),
        since: summary ? summary.at.getTime() : null,
        agenda: [
          { text: "How's going?", kids: [] },
          { text: "Go over last 1:1 action items", kids: lastItems },
          { text: "Tasks prioritization", kids: [{ text: "Go over board and clean up" }, { text: "Agree on prioritization and estimations for the week" }, ...offTrack(p)] },
          { text: "General items", kids: [...myNotes(p), ...slack] },
          { text: "Anything to raise?", kids: [] },
        ],
        todos: prev?.todos || [],
      });
    } catch (e) {
      s.error = errorText(e, App.config.connectors.slack);
    }
    s.busy = null; bump(); People.refresh();
  }

  // A pasted Jira URL becomes its key first, so every ticket ends up as one [RND-123](link) and is never linked twice.
  function jiraLinks(text) {
    const site = App.config.jiraSite;
    return text.replace(new RegExp(`https?://${site.replace(/\./g, "\\.")}/browse/(RND-\\d+)\\S*`, "gi"), "$1")
      .replace(/(^|[^\w\-\/\[])(RND-\d+)(?![\w\-\]])/gi, (_, pre, key) => `${pre}[${key.toUpperCase()}](https://${site}/browse/${key.toUpperCase()})`);
  }

  // One builder for what is sent and what the preview shows, so the two can't differ.
  function summary(doc, forSlack) {
    const lines = doc.todos.filter(t => t.text.trim()).map(t => {
      const who = App.config.people.find(x => x.id === t.owner);
      const mention = forSlack && who?.slackId ? `<@${who.slackId}>` : "@" + (who?.name.replace(" (me)", "") || t.owner);
      return `${forSlack ? "-" : "\u2022"} ${forSlack ? jiraLinks(t.text.trim()) : t.text.trim()} \u2013 ${mention}`;
    });
    const title = `1:1 summary \u2013 ${fmtDate(new Date())}`;
    return (forSlack ? `**${title}**` : title) + "\n" + lines.join("\n");
  }

  async function send(p) {
    const s = st(p.id);
    if (s.sending || !s.doc) return;
    s.sending = true; s.error = null; bump(); People.refresh();
    try {
      await App.mcp.callTool(App.config.connectors.slack, "slack_send_message", { channel_id: p.oneOnOneChannel, message: summary(s.doc, true) }, { cache: false });
      s.sent = new Date(); s.preview = false;
      const covered = s.doc.agenda.flatMap(a => a.kids).filter(k => k.noteId && k.checked).map(k => k.noteId);
      save(p.id, null, null);
      for (const id of covered) await Notes.setChecked(id, true);
    } catch (e) {
      s.error = (e?.code === "server_unavailable" || e?.code === "upstream_error")
        ? "Slack didn't confirm the message. Check the channel before sending again, so it isn't posted twice."
        : errorText(e, App.config.connectors.slack);
    }
    s.sending = false; bump(); People.refresh();
  }

  function keepAsTodo(p, it) {
    let text = it.text.trim(), owner = p.id;
    for (const x of App.config.people.filter(x => x.id === p.id || x.self)) {
      const m = text.match(new RegExp(`\\s[\u2013-]\\s*@?${x.name.split(" ")[0]}(\\s+\\S+)?\\s*$`, "i"));
      if (m) { text = text.slice(0, m.index).trim(); owner = x.id; break; }
    }
    return { id: Math.random().toString(36).slice(2, 10), text, owner };
  }

  function autosize(ta) {
    const fit = () => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; };
    ta.rows = 1;
    ta.addEventListener("input", fit);
    requestAnimationFrame(fit);
    return ta;
  }

  function itemRow(p, it, cls, onDelete, onToggle, onEdit, onKeep) {
    const r = el("div", "pp-item " + cls + (it.checked ? " done" : ""));
    if (it.noteId && onToggle) {
      const cb = el("input"); cb.type = "checkbox"; cb.checked = !!it.checked;
      cb.title = "Covered in the 1:1. It's ticked off in Notes for next meeting when you publish.";
      cb.setAttribute("aria-label", "Covered in this 1:1");
      cb.onchange = () => onToggle(cb.checked);
      r.append(cb);
    } else r.append(el("span", "dot", cls === "top" ? "•" : "◦"));
    const t = el("span", "txt");
    if (it.key) { const a = el("a", "key", it.key); a.href = `https://${App.config.jiraSite}/browse/${it.key}`; a.target = "_blank"; a.rel = "noopener"; t.append(a); }
    t.append(onEdit ? editableText(it.text, onEdit) : document.createTextNode(it.text));
    if (it.why) { t.append(document.createTextNode(" — ")); t.append(el("span", "why", it.why)); }
    if (it.when) { t.append(document.createTextNode(" ")); t.append(el("span", "when", "· " + it.when)); }
    r.append(t);
    if (onKeep) {
      const k = el("button", "btn sm keep", it.kept ? "Kept" : "Keep"); k.type = "button"; k.disabled = !!it.kept;
      k.title = it.kept ? "Already copied to the to-do list" : "Copy to the to-do list, where you can edit it";
      k.onclick = onKeep; r.append(k);
    }
    if (it.tag) r.append(el("span", "tag " + it.tag, TAGS[it.tag]));
    if (onDelete) { const x = el("button", "act", "×"); x.type = "button"; x.setAttribute("aria-label", "Remove from agenda"); x.onclick = onDelete; r.append(x); }
    return r;
  }

  function ownerSelect(p, value, onChange, id) {
    const sel = el("select", "owner"); if (id) sel.id = id; sel.setAttribute("aria-label", "Owner");
    const me = App.config.people.find(x => x.self);
    for (const [v, label] of [[p.id, p.short], [me.id, selfName()]]) { const o = el("option", null, label); o.value = v; o.selected = v === value; sel.append(o); }
    sel.onchange = () => onChange(sel.value);
    return sel;
  }

  let todoTimer = null;
  function render(p, host) {
    const key = p.id + ":" + version;
    if (drawn === key && host.childElementCount) return;
    if ((editing || App.editingText) && drawn?.startsWith(p.id + ":")) return;
    drawn = key;
    host.textContent = "";
    if (!p.oneOnOneChannel) return;
    const s = st(p.id), doc = s.doc;
    if (!doc && !s.busy && !s.error && !s.sent) return;
    const panel = el("section", "panel pp");
    const ph = el("div", "ph");
    ph.append(el("h3", null, "1:1 prep"));
    const r = el("div", "pp-hr");
    if (doc) r.append(el("span", "asof", `Generated ${fmtTime(doc.generatedAt)}${doc.since ? ` · Slack since last summary (${shortDate(new Date(doc.since))})` : " · no earlier summary found in Slack"}`));
    const x = el("button", "act close", "×"); x.type = "button"; x.title = "Close without publishing"; x.setAttribute("aria-label", "Close without publishing");
    x.onclick = () => {
      if (doc?.todos?.some(t => t.text.trim()) && !s.confirmClose) { s.confirmClose = true; bump(); People.refresh(); return; }
      s.confirmClose = false; s.preview = false; s.sent = null; s.error = null; save(p.id, null); People.refresh();
    };
    r.append(x); ph.append(r); panel.append(ph);
    if (s.confirmClose) {
      const c = el("div", "pp-confirm");
      c.append(el("span", null, "Close without publishing? Your to-dos will be discarded."));
      const ok = el("button", "btn sm primary", "Discard"); ok.type = "button"; ok.onclick = () => { s.confirmClose = false; save(p.id, null); People.refresh(); };
      const no = el("button", "btn sm", "Keep editing"); no.type = "button"; no.onclick = () => { s.confirmClose = false; bump(); People.refresh(); };
      c.append(no, ok); panel.append(c);
    }
    if (s.error) panel.append(el("div", "notice", s.error));
    if (s.sent && !doc) { panel.append(el("div", "pp-sent", `Summary sent to ${p.short}'s 1:1 channel at ${fmtTime(s.sent)}.`)); host.append(panel); return; }
    if (s.busy) { panel.append(el("div", "pp-loading", s.busy)); host.append(panel); return; }
    if (!doc) { host.append(panel); return; }

    const body = el("div", "pp-body");
    const left = el("div", "pp-col"); left.append(el("h4", null, "Agenda"));
    doc.agenda.forEach((top, ti) => {
      left.append(itemRow(p, top, "top", null, null, v => {
        const next = structuredClone(st(p.id).doc); next.agenda[ti].text = v; save(p.id, next); People.refresh();
      }));
      top.kids.forEach((k, ki) => left.append(itemRow(p, k, "sub", k.tag ? () => {
        const next = structuredClone(doc); next.agenda[ti].kids.splice(ki, 1); save(p.id, next); People.refresh();
      } : null, v => {
        const next = structuredClone(doc); next.agenda[ti].kids[ki].checked = v; save(p.id, next); People.refresh();
      }, v => {
        const next = structuredClone(st(p.id).doc); next.agenda[ti].kids[ki].text = v; save(p.id, next); People.refresh();
      }, k.tag === "last" ? () => {
        const next = structuredClone(st(p.id).doc), kid = next.agenda[ti].kids[ki];
        kid.kept = true; next.todos.push(keepAsTodo(p, kid)); save(p.id, next); People.refresh();
      } : null)));
    });
    body.append(left);

    const right = el("div", "pp-col"); right.append(el("h4", null, "To-do"));
    if (!doc.todos.length) right.append(el("div", "empty", "Add the action items you agree on, each with an owner."));
    doc.todos.forEach((t, i) => {
      const row = el("div", "pp-item");
      const inp = autosize(el("textarea", "todo-txt")); inp.value = t.text; inp.id = "todo-" + t.id; inp.setAttribute("aria-label", "To-do");
      inp.onfocus = () => { editing = true; };
      inp.onblur = () => { editing = false; };
      inp.onkeydown = e => { if (e.key === "Enter" && !e.isComposing) e.preventDefault(); };
      inp.oninput = () => {
        clearTimeout(todoTimer);
        const v = inp.value;
        todoTimer = setTimeout(() => { const next = structuredClone(st(p.id).doc); const tt = next.todos.find(z => z.id === t.id); if (tt) { tt.text = v; save(p.id, next); } }, 700);
      };
      const del = el("button", "act", "×"); del.type = "button"; del.setAttribute("aria-label", "Remove to-do");
      del.onclick = () => { const next = structuredClone(doc); next.todos.splice(i, 1); save(p.id, next); People.refresh(); };
      row.append(el("span", "dot", "•"), inp, ownerSelect(p, t.owner, v => { const next = structuredClone(st(p.id).doc); next.todos[i].owner = v; save(p.id, next); People.refresh(); }), del);
      right.append(row);
    });
    const add = el("form", "pp-add"); add.autocomplete = "off";
    const ai = autosize(el("textarea")); ai.id = "todoAdd";
    ai.onkeydown = e => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); add.requestSubmit(); } }; ai.placeholder = "Add a to-do"; ai.setAttribute("aria-label", "New to-do"); ai.enterKeyHint = "done";
    ai.oninput = () => { const b = $("ppPublish"); if (b) b.disabled = !doc.todos.some(t => t.text.trim()) && !ai.value.trim(); };
    add.append(el("span", "plus", "+"), ai, ownerSelect(p, s.newOwner || p.id, v => { s.newOwner = v; }, "todoOwner"));
    add.onsubmit = e => {
      e.preventDefault();
      const v = ai.value.trim(); if (!v) return;
      const next = structuredClone(st(p.id).doc);
      next.todos.push({ id: Math.random().toString(36).slice(2, 10), text: v, owner: $("todoOwner").value });
      save(p.id, next); People.refresh(); $("todoAdd")?.focus();
    };
    right.append(add);
    body.append(right);
    panel.append(body);

    const bar = el("div", "pp-bar");
    bar.append(el("span", "asof", `Publish sends the to-do list to ${p.short}'s 1:1 Slack channel and ticks off the notes you checked.`));
    const pub = el("button", "btn primary", "Publish"); pub.type = "button"; pub.id = "ppPublish";
    pub.disabled = !doc.todos.some(t => t.text.trim());
    // Typed text may not be saved yet (to-do edits save after a pause, the add field only on Enter), so take it from the inputs.
    pub.onclick = () => {
      clearTimeout(todoTimer);
      const next = structuredClone(st(p.id).doc);
      panel.querySelectorAll(".todo-txt").forEach(inp => { const t = next.todos.find(z => "todo-" + z.id === inp.id); if (t) t.text = inp.value; });
      const pending = $("todoAdd")?.value.trim();
      if (pending) next.todos.push({ id: Math.random().toString(36).slice(2, 10), text: pending, owner: $("todoOwner")?.value || p.id });
      if (!next.todos.some(t => t.text.trim())) return;
      s.preview = true;
      editing = false;
      save(p.id, next);
      People.refresh();
    };
    bar.append(pub); panel.append(bar);

    if (s.preview) {
      const pv = el("div", "pp-preview");
      const hh = el("div", "pv-h"); hh.append(el("span", null, `To: ${p.short}'s 1:1 channel`), el("span", null, "Sent as you")); pv.append(hh);
      pv.append(el("pre", null, summary(doc, false)));
      const ff = el("div", "pv-f");
      const cancel = el("button", "btn", "Cancel"); cancel.type = "button"; cancel.onclick = () => { s.preview = false; bump(); People.refresh(); };
      const go = el("button", "btn primary", s.sending ? "Sending…" : "Send to Slack"); go.type = "button"; go.disabled = s.sending;
      go.onclick = () => send(p);
      ff.append(cancel, go); pv.append(ff); panel.append(pv);
    }
    host.append(panel);
  }

  function init() {
    if (App.userCol) attach(App.userCol); else App.storeReady.push(attach);
  }

  return { init, render, generate, can: p => !!p.oneOnOneChannel };
})();
