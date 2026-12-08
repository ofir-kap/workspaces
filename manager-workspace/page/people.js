const People = (() => {
  let current = null, showChecked = true, justDragged = false, subFor = null, subDraft = "", subFocus = false, tagFor = null;
  const wide = matchMedia("(min-width: 760px)");

  const people = () => {
    const list = App.config.people.filter(p => !p.self), order = App.state.prefs.order;
    if (!order) return list;
    const rank = id => { const i = order.indexOf(id); return i < 0 ? 999 : i; };
    return [...list].sort((a, b) => rank(a.id) - rank(b.id));
  };
  const person = () => App.config.people.find(p => p.id === current && !p.self) || App.config.people.find(p => !p.self);
  const hm = d => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

  function meetingsFor(p) {
    const email = p.email.toLowerCase();
    return App.state.calendar.events.filter(ev => ev.attendees.some(a => a.email === email && a.status !== "declined"));
  }

  function clockView(iss) {
    const { hoursPerDay, yellowOver, redOver } = App.config.clock;
    const c = iss.clock;
    if (c === undefined) return el("span", "clock pending", "…");
    if (c === null) return el("span", null, "Not started");
    if (c.error) return el("span", null, "Clock unavailable");
    if (c.end) return el("span", "clock stopped", `Took ${fmtDays(workDaysBetween(c.start, c.end))}`);
    const days = workDaysBetween(c.start, new Date());
    let cls = "";
    if (iss.estH) { const r = (days * hoursPerDay) / iss.estH; cls = r > redOver ? "late" : r > yellowOver ? "warn" : ""; }
    return el("span", "clock " + cls, `In progress ${fmtDays(days)}`);
  }

  function renderTabs() {
    const tabs = $("tabs"); tabs.textContent = "";
    const notes = App.state.notes.items;
    for (const p of people()) {
      const b = el("button", "tab"); b.type = "button"; b.setAttribute("role", "tab");
      b.dataset.id = p.id;
      b.title = "Drag to reorder (Alt + arrow keys also work)";
      b.setAttribute("aria-selected", String(p.id === person().id));
      b.append(el("span", null, wide.matches ? p.name : p.short));
      const open = App.state.notes.status === "ok" ? topsFor(p.id).filter(n => !n.checkedAt).length : 0;
      if (open) b.append(el("span", "count", String(open)));
      b.addEventListener("pointerdown", e => Drag.start(e, { node: b, ghost: false, id: p.id, onStart: d => d.node.classList.add("dragging"), onMove: tabMove, onDrop: tabDrop, onCancel: clearMarks }));
      b.addEventListener("contextmenu", e => { if (Drag.active()) e.preventDefault(); });
      b.addEventListener("keydown", e => {
        if (!e.altKey) return;
        if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); moveBy(p.id, -1); }
        if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); moveBy(p.id, 1); }
      });
      b.onclick = () => { if (justDragged) return; current = p.id; try { localStorage.setItem("dfp-tab", p.id); } catch (e) {} render(); };
      tabs.append(b);
    }
  }

  function renderHeader(p) {
    const head = $("person"); head.textContent = "";
    const left = el("div"); left.append(el("h2", null, p.name));
    const meta = el("div", "meta");
    if (p.role) meta.append(el("span", null, p.role));
    if (p.cadence) meta.append(el("span", null, p.cadence));
    if (meta.childNodes.length) left.append(meta);
    head.append(left);
    const right = el("div", "hdr-r");
    if (!p.self && App.state.calendar.status === "ok") {
      const next = meetingsFor(p).find(ev => new Date(ev.end || ev.start) > new Date());
      right.append(el("span", "nextchip", next ? `Next: ${dayLabel(new Date(next.start))}${next.start.includes("T") ? " · " + hm(new Date(next.start)) : ""}` : "No meeting this week"));
    }
    if (typeof Prep !== "undefined" && Prep.can(p)) {
      const b = el("button", "btn primary", "Prepare 1:1"); b.type = "button";
      b.title = "Build the agenda from Slack, Jira and your notes";
      b.onclick = () => Prep.generate(p);
      right.append(b);
    }
    if (right.childElementCount) head.append(right);
  }

  function renderTasks(p) {
    const s = App.state.jira, ul = $("tasks"), sum = $("tasksum");
    ul.textContent = ""; sum.textContent = "";
    const mine = s.issues.filter(i => i.assignee === p.jiraAccountId);
    $("sprintname").textContent = [...new Set(mine.flatMap(i => i.sprints.map(sp => sp.name)))].join(" · ");
    $("jiraFoot").textContent = s.at ? `Jira · as of ${fmtTime(s.at)} · refreshes every ${App.config.refreshMinutes.jira} min` : "Jira";
    if (s.status === "error") { ul.append(el("li", "empty err", s.error)); if (!mine.length) return; }
    if (!s.at) { ul.append(el("li", "empty", "Loading tickets…")); return; }
    const order = App.config.statusOrder;
    const rank = st => { const i = order.indexOf(st); return i < 0 ? order.length : i; };
    mine.sort((a, b) => rank(a.status) - rank(b.status));
    for (const st of [...new Set(mine.map(i => i.status))].sort((a, b) => rank(a) - rank(b))) {
      sum.append(el("span", "pill " + statusClass(st), `${mine.filter(i => i.status === st).length} ${st}`));
    }
    if (!mine.length) ul.append(el("li", "empty", "No tickets in the current sprint."));
    for (const iss of mine) {
      const li = el("li", "task");
      const a = el("a", "key", iss.key); a.href = `https://${App.config.jiraSite}/browse/${iss.key}`; a.target = "_blank"; a.rel = "noopener";
      li.append(a, el("span", "sum", iss.summary), el("span", "pill " + statusClass(iss.status), iss.status));
      const m = el("div", "tmeta");
      m.append(el("span", null, iss.estH == null ? "No estimate" : `Est ${fmtDays(iss.estH / App.config.clock.hoursPerDay)}`), clockView(iss));
      li.append(m);
      ul.append(li);
    }
  }

  function noteRow(note, isChild) {
    const row = el("div", "note" + (isChild ? " child" : "") + (note.checkedAt ? " done" : ""));
    const cb = el("input"); cb.type = "checkbox"; cb.checked = !!note.checkedAt; cb.id = "n-" + note.id;
    cb.onchange = () => Notes.setChecked(note.id, cb.checked);
    const prefix = isChild ? "" : parentPrefix(note, person().id);
    const txt = editableText(note.text, v => Notes.edit(note.id, v), { cls: "txt", mention: () => person().id });
    if (prefix) { const wrap = el("span", "txt"); wrap.append(el("span", "pre", prefix + " \u2013 "), txt); txt.className = "etext"; row.append(cb, wrap); }
    else row.append(cb, txt);
    const others = isChild ? (note.tags || []) : noteLists(note);
    for (const pid of others.filter(x => x !== person().id)) row.append(el("span", "ptag", "@" + (App.config.people.find(x => x.id === pid)?.short || pid)));
    if (note.checkedAt && !isChild) row.append(el("span", "when", dayLabel(new Date(note.checkedAt))));
    if (App.userCol) {
      const tg = el("button", "act" + (tagFor === note.id ? " on" : ""), "@"); tg.type = "button"; tg.title = "Tag people: the note also shows on their tab"; tg.setAttribute("aria-label", "Tag people");
      tg.onclick = () => { tagFor = tagFor === note.id ? null : note.id; render(); };
      row.append(tg);
    }
    if (!isChild && !note.checkedAt && App.userCol) {
      const sub = el("button", "act", "↳"); sub.type = "button"; sub.title = "Add sub-point"; sub.setAttribute("aria-label", "Add sub-point");
      sub.onclick = () => { subFor = note.id; subDraft = ""; subFocus = true; render(); };
      row.append(sub);
    }
    const shared = noteLists(note).length > 1;
    const del = el("button", "act del", "×"); del.type = "button";
    del.title = shared ? "Remove from this tab (it stays on the other tabs)" : "Delete note";
    del.setAttribute("aria-label", del.title);
    del.onclick = () => Notes.removeFrom(note.id, person().id);
    row.append(del);
    return row;
  }

  const picker = n => tagPicker(n, person().id, () => { tagFor = null; render(); });

  function subForm(parentId) {
    const f = el("form", "add sub"); f.autocomplete = "off";
    const inp = el("input"); inp.id = "subnote"; inp.placeholder = "Add a sub-point (@ to tag)"; inp.setAttribute("aria-label", "New sub-point"); inp.enterKeyHint = "done";
    Mention.attach(inp, () => person().id);
    inp.value = subDraft;
    inp.oninput = () => { subDraft = inp.value; };
    inp.onkeydown = e => { if (e.key === "Escape") { subFor = null; subDraft = ""; render(); } };
    inp.onblur = () => setTimeout(() => { if (subFor === parentId && !subDraft.trim() && document.activeElement?.id !== "subnote") { subFor = null; render(); } }, 150);
    f.onsubmit = e => { e.preventDefault(); const v = subDraft.trim(); if (!v) return; subDraft = ""; subFocus = true; Notes.add(person().id, v, parentId); render(); };
    f.append(el("span", "plus", "+"), inp);
    return f;
  }

  function renderNotes(p) {
    if (App.editingText) return;
    const n = App.state.notes, open = $("open"), checked = $("checked");
    const hadFocus = document.activeElement?.id === "subnote";
    open.textContent = ""; checked.textContent = "";
    $("notesErr").hidden = !n.error; $("notesErr").textContent = n.error || "";
    $("addform").hidden = !App.userCol;
    if (n.status === "loading") { open.append(el("div", "empty", "Loading notes…")); }
    const tops = topsFor(p.id);
    const kids = id => n.items.filter(x => x.parentId === id).sort((a, b) => a.createdAt - b.createdAt);
    const openTops = tops.filter(x => !x.checkedAt).sort((a, b) => a.createdAt - b.createdAt);
    const doneTops = tops.filter(x => x.checkedAt).sort((a, b) => b.checkedAt - a.checkedAt);
    if (subFor && !openTops.some(t => t.id === subFor)) subFor = null;
    if (tagFor && !n.items.some(t => t.id === tagFor)) tagFor = null;
    for (const t of openTops) {
      open.append(noteRow(t, false));
      if (tagFor === t.id) open.append(picker(t));
      for (const c of t.parentId ? [] : kids(t.id)) { open.append(noteRow(c, true)); if (tagFor === c.id) open.append(picker(c)); }
      if (subFor === t.id) open.append(subForm(t.id));
    }
    for (const t of doneTops) {
      checked.append(noteRow(t, false));
      if (tagFor === t.id) checked.append(picker(t));
      for (const c of t.parentId ? [] : kids(t.id)) { checked.append(noteRow(c, true)); if (tagFor === c.id) checked.append(picker(c)); }
    }
    if (n.status === "ok" && !openTops.length) open.append(el("div", "empty", "Nothing open. Add a point below."));
    $("ctoggle").hidden = !doneTops.length;
    $("ctoggle").setAttribute("aria-expanded", String(showChecked));
    $("clabel").textContent = `${doneTops.length} checked item${doneTops.length === 1 ? "" : "s"}`;
    checked.hidden = !showChecked || !doneTops.length;
    if ((hadFocus || subFocus) && $("subnote")) { const inp = $("subnote"); inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    subFocus = false;
  }

  function renderMeetings(p) {
    const s = App.state.calendar, ul = $("meetings");
    ul.textContent = "";
    if (s.range) {
      const thu = new Date(s.range.to); thu.setDate(thu.getDate() - 1);
      $("mtgRange").textContent = `${s.range.nextWeek ? "Next week · " : ""}${dayLabel(s.range.sunday)} – ${dayLabel(thu)}`;
    }
    $("calFoot").textContent = s.at ? `Calendar · as of ${fmtTime(s.at)} · refreshes every ${App.config.refreshMinutes.calendar} min` : "Calendar";
    if (s.status === "error") { ul.append(el("li", "empty err", s.error)); return; }
    if (!s.at) { ul.append(el("li", "empty", "Loading meetings…")); return; }
    const list = meetingsFor(p);
    if (!list.length) ul.append(el("li", "empty", "No shared meetings this week."));
    for (const ev of list) {
      const start = new Date(ev.start), timed = ev.start.includes("T");
      const li = el("li", "mtg");
      li.append(el("span", "d", dayLabel(start)), el("span", "t", timed ? `${hm(start)}–${hm(new Date(ev.end))}` : "All day"), el("span", "n", ev.title));
      ul.append(li);
    }
  }

  function render() {
    if (!App.config || $("sec-people").hidden || Drag.active()) return;
    const p = person();
    renderTabs();
    renderHeader(p);
    if (typeof Prep !== "undefined") Prep.render(p, $("prepHost"));
    const hasJira = !!p.jiraAccountId;
    $("grid").className = "grid" + (hasJira ? "" : " nojira");
    $("taskpanel").hidden = !hasJira;
    $("mtgpanel").hidden = false;
    if (hasJira) renderTasks(p);
    renderNotes(p);
    renderMeetings(p);
  }

  function saveOrder(ids) { App.state.prefs.order = ids; Notes.saveOrder(ids); render(); }
  function moveBy(id, delta) {
    const ids = people().map(p => p.id), i = ids.indexOf(id), j = i + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    saveOrder(ids);
    document.querySelector(`.tab[data-id="${id}"]`)?.focus();
  }

  const clearMarks = () => document.querySelectorAll(".tab").forEach(t => t.classList.remove("drop-before", "drop-after", "dragging"));
  function tabMove(e, d) {
    document.querySelectorAll(".tab").forEach(t => t.classList.remove("drop-before", "drop-after"));
    const t = document.elementFromPoint(e.clientX, e.clientY)?.closest(".tab");
    d.target = null;
    if (!t || t.dataset.id === d.id) return;
    const r = t.getBoundingClientRect();
    d.side = wide.matches ? (e.clientY < r.top + r.height / 2 ? "before" : "after") : (e.clientX < r.left + r.width / 2 ? "before" : "after");
    d.target = t.dataset.id; t.classList.add("drop-" + d.side);
  }
  function tabDrop(e, d) {
    clearMarks();
    justDragged = true; setTimeout(() => justDragged = false, 0);
    if (!d.target) return;
    const ids = people().map(p => p.id).filter(id => id !== d.id);
    let to = ids.indexOf(d.target); if (d.side === "after") to++;
    ids.splice(to, 0, d.id);
    saveOrder(ids);
  }

  function init() {
    try { const t = localStorage.getItem("dfp-tab"); if (App.config.people.some(p => p.id === t)) current = t; } catch (e) {}
    current = current || App.config.people[0].id;
    wide.addEventListener("change", render);
    Mention.attach($("newnote"), () => person().id);
    $("newnote").placeholder = "Add a point (@ to tag)";
    $("addform").addEventListener("submit", e => {
      e.preventDefault();
      const v = $("newnote").value.trim();
      if (!v || !App.userCol) return;
      $("newnote").value = "";
      Notes.add(person().id, v);
    });
    $("ctoggle").onclick = () => { showChecked = !showChecked; render(); };
    App.listeners.push(render);
    render();
  }

  return { init, refresh: render };
})();
