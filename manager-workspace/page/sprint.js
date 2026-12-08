const Sprint = (() => {
  const DAY_W = 92, EXTRA_W = 64, ROW_H = 36, SPAD = 26;
  const off = { status: "idle", error: null, at: null, events: [], onCall: [], to: null };
  let doc = null, docLoaded = false, selKey = null, resizing = false, calCache = null;
  const visible = () => !$("sec-sprint").hidden;
  const cfg = () => App.config.sprint;

  const parseIso = s => { const [y, m, d] = s.slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); };
  const isWork = d => App.config.workDays.includes(d.getDay());
  const personName = id => App.config.people.find(p => p.id === id)?.name || id;
  const DONE = () => App.config.clock.stopStatuses.map(s => s.toLowerCase());
  const NOT_STARTED = () => App.config.clock.notStartedStatuses.map(s => s.toLowerCase());
  const isStatus = (st, list) => list.includes(String(st).toLowerCase());

  function currentSprint() {
    const all = new Map();
    for (const i of App.state.jira.issues) for (const sp of i.sprints || []) all.set(sp.id, sp);
    const list = [...all.values()];
    return list.find(sp => sp.boardId === cfg().boardId) || list[0] || null;
  }

  function calendar(sp) {
    const cacheKey = [sp.id, sp.startDate, sp.endDate, App.config.workDays].join("|");
    if (calCache?.key === cacheKey) return calCache.cal;
    const start = new Date(sp.startDate), end = new Date(sp.endDate);
    const first = new Date(start); first.setHours(0, 0, 0, 0);
    const days = [];
    for (let d = new Date(first); d < end; d.setDate(d.getDate() + 1)) if (isWork(d)) days.push(new Date(d));
    const extra = [];
    for (let d = new Date(days.length ? days[days.length - 1] : first); extra.length < cfg().extraDaysAfterEnd;) { d.setDate(d.getDate() + 1); if (isWork(d)) extra.push(new Date(d)); }
    const cal = { days, all: days.concat(extra), n: days.length };
    calCache = { key: cacheKey, cal };
    return cal;
  }

  function posOf(cal, when) {
    const t = new Date(when), day = new Date(t); day.setHours(0, 0, 0, 0);
    const frac = Math.min(1, Math.max(0, (t.getHours() + t.getMinutes() / 60 - cfg().workdayStartHour) / cfg().workdayHours));
    const idx = cal.all.findIndex(d => d.getTime() === day.getTime());
    if (idx >= 0) return idx + frac;
    if (day < cal.all[0]) return -0.5;
    const next = cal.all.findIndex(d => d > day);
    return next >= 0 ? next : cal.all.length;
  }

  function calOffFor(pid, dayIso) {
    const email = App.config.people.find(p => p.id === pid)?.email?.toLowerCase();
    if (!email) return null;
    return off.events.find(ev => ev.organizer === email && calOffAmt(ev, dayIso) > 0) || null;
  }
  // Timed events (e.g. "Sun 09:00 – Wed 07:00") count by how much of the working day they cover.
  function calOffAmt(ev, dayIso) {
    if (!ev.start.includes("T")) return ev.start <= dayIso && dayIso < ev.end ? 1 : 0;
    const from = new Date(dayIso); from.setHours(cfg().workdayStartHour, 0, 0, 0);
    const to = new Date(from.getTime() + cfg().workdayHours * 36e5);
    const share = Math.max(0, Math.min(new Date(ev.end), to) - Math.max(new Date(ev.start), from)) / (to - from);
    return share >= 0.75 ? 1 : share >= 0.25 ? 0.5 : 0;
  }
  const calDefaultOff = (pid, k) => { const ev = calOffFor(pid, k); return ev ? calOffAmt(ev, k) : 0; };
  // On-call shifts (Opsgenie, imported into Google Calendar) are titled "<Full Name> (user) is on call ...". A working day counts if the shift overlaps its working hours.
  function onCallOn(pid, day) {
    const name = App.config.people.find(p => p.id === pid)?.name?.replace(" (me)", "").toLowerCase();
    if (!name) return null;
    const from = new Date(day); from.setHours(cfg().workdayStartHour, 0, 0, 0);
    const to = new Date(from.getTime() + cfg().workdayHours * 36e5);
    return off.onCall.find(ev => ev.title.toLowerCase().startsWith(name) && new Date(ev.start) < to && new Date(ev.end) > from) || null;
  }
  function onCallLayer(lane, cal, xOf, pid) {
    for (let i = 0; i < cal.all.length; i++) {
      if (!onCallOn(pid, cal.all[i])) continue;
      const o = el("div", "sp-oncall"); o.style.left = xOf(i) + "px"; o.style.width = (xOf(i + 1) - xOf(i)) + "px"; lane.append(o);
    }
  }

  function offOn(pid, k) {
    const manual = doc?.off?.[pid]?.[k];
    if (manual != null) return manual;
    return calDefaultOff(pid, k);
  }
  function offAmount(cal, pid, i) {
    const d = cal.all[i];
    return d ? offOn(pid, iso(d)) : 0;
  }
  function toggleOff(pid, k) {
    const amt = offOn(pid, k), nextAmt = { 0: 1, 1: 0.5, 0.5: 0 }[amt], calDefault = calDefaultOff(pid, k);
    commit(x => {
      x.off[pid] = x.off[pid] || {};
      if (nextAmt === calDefault) delete x.off[pid][k]; else x.off[pid][k] = nextAmt;
    }, "Day off changed");
  }

  // The plan finalized on the Sprint plan page targets the next sprint's dates; once Jira starts that sprint, it is matched here by start date.
  const dayOf = v => { const d = new Date(v); d.setHours(0, 0, 0, 0); return d; };
  function finalizedFor(sp, d = doc) {
    const f = d?.finalized;
    if (!f || !sp) return null;
    return Math.abs(dayOf(sp.startDate) - parseIso(f.startIso)) <= 2 * 864e5 ? f.placed : null;
  }
  const placedFor = (sp, d = doc) => d?.placed?.[sp.id] ?? finalizedFor(sp, d) ?? null;
  function addWork(cal, pid, pos, amount) {
    let left = Math.max(amount, 0.25);
    for (let guard = 0; guard < 400 && left > 1e-9; guard++) {
      const i = Math.floor(pos + 1e-9), cap = 1 - offAmount(cal, pid, i);
      const room = (i + 1 - pos) * cap;
      if (room >= left) return pos + left / (cap || 1);
      left -= room; pos = i + 1;
    }
    return pos;
  }
  function workBetween(cal, pid, a, b) {
    let t = 0;
    for (let i = Math.floor(a); i < Math.ceil(b); i++) t += (Math.min(b, i + 1) - Math.max(a, i)) * (1 - offAmount(cal, pid, i));
    return t;
  }

  function sprintTickets(sp) {
    const ids = new Map(App.config.people.filter(p => cfg().people.includes(p.id) && p.jiraAccountId).map(p => [p.jiraAccountId, p.id]));
    return App.state.jira.issues.filter(i => ids.has(i.assignee) && (i.sprints || []).some(x => x.id === sp.id)).map(i => ({ ...i, who: ids.get(i.assignee) }));
  }

  function planFor(cal, sp, t, today) {
    const pl = placedFor(sp)?.[t.key];
    if (!pl) return null;
    const end = addWork(cal, t.who, pl.start, pl.days);
    const out = { start: pl.start, end, days: pl.days };
    if (isStatus(t.status, NOT_STARTED()) && today > pl.start) out.lateStart = [pl.start, Math.min(today, end)];
    const clock = t.clock && !t.clock.error ? t.clock : null;
    const finished = isStatus(t.status, DONE()) ? (clock?.end ? posOf(cal, clock.end) : null) : today;
    if (finished != null && finished > end) out.lateEnd = [end, finished];
    return out;
  }

  let persist = null;
  function commit(mutate, label = "Sprint plan changed", before = null) {
    const prev = before || structuredClone({ placed: {}, off: {}, ...(doc || {}) });
    const next = structuredClone(prev);
    const sp = currentSprint();
    if (sp && !next.placed[sp.id]) { const f = finalizedFor(sp, next); if (f) next.placed[sp.id] = structuredClone(f); }
    mutate(next);
    next.rev = newRev();
    doc = next;
    render();
    if (!App.userCol) { showErr("Changes can't be saved in this view. Open the page signed in to claude.ai."); return; }
    persist = persist || persister("sprintplan", msg => showErr(msg));
    persist(next);
    if (label) setUndo(label, async () => {
      if (doc?.rev !== next.rev) return false;
      commit(x => { x.placed = prev.placed; x.off = prev.off; }, null);
    });
  }
  function showErr(msg) { const n = $("spErr"); n.hidden = !msg; n.textContent = msg || ""; }

  async function loadOff() {
    const sp = currentSprint();
    if (!App.mcp || !sp) return;
    if (off.status === "loading") return;
    const cal = calendar(sp);
    off.status = "loading";
    try {
      const from = new Date(cal.all[0]), len = new Date(sp.endDate) - new Date(sp.startDate);
      const to = new Date(new Date(sp.endDate).getTime() + len + 7 * 864e5);
      const payload = await call(App.config.connectors.calendar, "list_events", { calendar_id: cfg().daysOffCalendarId, time_min: from.toISOString(), time_max: to.toISOString(), max_results: 100 });
      off.events = normalizeEvents(payload).map(ev => ({ ...ev, start: ev.start.slice(0, ev.start.includes("T") ? 25 : 10), end: (ev.end || ev.start).slice(0, (ev.end || ev.start).includes("T") ? 25 : 10) }));
      if (cfg().onCallCalendarId) {
        const oc = await call(App.config.connectors.calendar, "list_events", { calendar_id: cfg().onCallCalendarId, time_min: from.toISOString(), time_max: to.toISOString(), max_results: 100 });
        off.onCall = normalizeEvents(oc).filter(ev => ev.start.includes("T")).map(ev => ({ title: ev.title, start: ev.start, end: ev.end }));
      }
      off.status = "ok"; off.error = null; off.at = Date.now(); off.to = to.toISOString();
      saveCache();
    } catch (e) {
      off.status = "error"; off.error = errorText(e, App.config.connectors.calendar);
    }
    render();
    emit();
  }

  function offButton(pid, k) {
    const amt = offOn(pid, k), ev = calOffFor(pid, k);
    const b = el("button", amt ? "set" : "", amt === 1 ? "Off" : amt === 0.5 ? "\u00bd off" : "+ off"); b.type = "button";
    b.title = (ev ? `Days Off calendar: ${ev.title}. ` : "") + "Click: day off \u2192 half day off \u2192 working";
    b.onclick = () => toggleOff(pid, k);
    return b;
  }

  function tkEl(t, cls, onTimeline) {
    const d = el("div", `sp-tk ${statusClass(t.status)}` + (t.estH == null ? " noest" : "") + (t.key === selKey ? " sel" : "") + (cls || ""));
    d.tabIndex = 0; d.dataset.key = t.key;
    if (onTimeline) d.append(ticketLink(t.key, t.summary)); else d.append(el("b", null, t.key), el("span", null, t.summary));
    d.dataset.tip = `${t.key} · ${t.summary}\n${t.status}`;
    d.addEventListener("pointerdown", e => {
      const resize = e.target.classList.contains("grip");
      Drag.start(e, { node: d, t, resize, ghost: !resize, onStart: dragStart, onMove: dragMove, onDrop: dragDrop, onClick: () => { selKey = t.key; render(); }, onCancel: () => { resizing = false; clearOver(); render(); } });
    });
    d.addEventListener("keydown", e => key(e, t));
    return d;
  }

  function render() {
    if (!App.config || !visible() || (Drag.active() && !resizing)) return;
    const sp = currentSprint(), j = App.state.jira;
    const grid = $("spGrid"), tray = $("spTray"), det = $("spDet");
    $("spAsof").textContent = [j.at ? `Jira · as of ${fmtTime(j.at)}` : "", off.at ? `Days Off · as of ${fmtTime(off.at)}` : ""].filter(Boolean).join(" · ");
    $("spOffErr").hidden = !off.error; $("spOffErr").textContent = off.error || "";
    grid.textContent = ""; tray.textContent = "";
    if (!sp) {
      $("spTitle").textContent = "Current sprint";
      tray.append(el("div", "empty", j.status === "error" ? j.error : "Loading the sprint from Jira…"));
      det.textContent = "";
      return;
    }
    const cal = calendar(sp), today = posOf(cal, new Date()), sid = sp.id;
    $("spTitle").textContent = sp.name;
    const tickets = sprintTickets(sp);
    const placed = placedFor(sp) || {};

    const free = tickets.filter(t => !placed[t.key]);
    if (!free.length) tray.append(el("div", "empty", tickets.length ? "Every sprint ticket is on the timeline." : "No tickets in this sprint for the people on this page."));
    for (const t of free) { const d = tkEl(t); d.append(el("span", "who", "· " + personName(t.who))); d.dataset.tip += `\nAssigned to ${personName(t.who)}`; tray.append(d); }

    const n = cal.all.length, colsTpl = `repeat(${cal.n}, ${DAY_W}px) repeat(${n - cal.n}, ${EXTRA_W}px)`;
    const xOf = d => d <= cal.n ? d * DAY_W : cal.n * DAY_W + (d - cal.n) * EXTRA_W;
    grid.style.gridTemplateColumns = `150px ${colsTpl}`;
    grid.append(el("div", "sp-lab"));
    cal.all.forEach((d, i) => {
      const h = el("div", "sp-hdr" + (Math.floor(today) === i ? " now" : "") + (i >= cal.n ? " after" : ""));
      if (i === cal.n) h.append(el("span", "aft", "After sprint end"));
      h.append(el("b", null, dayLabel(d, false)));
      grid.append(h);
    });

    for (const pid of cfg().people) {
      const items = laneItems(cal, sp, tickets, pid, today), { rows, count } = packRows(items);
      const h = count * ROW_H + SPAD + 6;
      const lab = el("div", "sp-lab"); lab.style.height = h + "px"; lab.append(el("span", "nm", personName(pid))); grid.append(lab);
      const lane = el("div", "sp-lane"); lane.dataset.person = pid; lane.style.gridColumn = `2 / span ${n}`; lane.style.height = h + "px";
      const cols = el("div", "sp-cols"); cols.style.gridTemplateColumns = colsTpl;
      for (let i = 0; i < n; i++) cols.append(el("i", Math.floor(today) === i ? "now" : ""));
      lane.append(cols);
      for (let i = 0; i < n; i++) {
        const amt = offAmount(cal, pid, i);
        if (!amt) continue;
        const o = el("div", "sp-off"); o.style.left = xOf(i) + "px"; o.style.width = (xOf(i + 1) - xOf(i)) * amt + "px"; lane.append(o);
      }
      onCallLayer(lane, cal, xOf, pid);
      const strip = el("div", "sp-strip"); strip.style.gridTemplateColumns = colsTpl;
      for (let i = 0; i < n; i++) {
        strip.append(offButton(pid, iso(cal.all[i])));
      }
      lane.append(strip);
      if (today >= 0 && today <= n) { const tl = el("div", "sp-today"); tl.style.left = xOf(today) + "px"; lane.append(tl); }
      const en = el("div", "sp-end"); en.style.left = xOf(cal.n) + "px"; lane.append(en);
      items.forEach(({ t, pl, key }) => {
        const top = SPAD + rows.get(key) * ROW_H + "px";
        const put = (node, a, b) => { const s0 = Math.max(a, 0), e0 = Math.min(b, n); node.style.left = xOf(s0) + "px"; node.style.width = Math.max(14, xOf(e0) - xOf(s0)) + "px"; node.style.top = top; lane.append(node); };
        const bar = tkEl(t, pl.lateEnd ? " joinR" : "", true);
        const grip = el("span", "grip"); grip.setAttribute("aria-hidden", "true"); bar.append(grip);
        put(bar, pl.start, pl.end);
        if (pl.lateStart) put(el("div", "sp-late over"), pl.lateStart[0], pl.lateStart[1]);
        if (pl.lateEnd) put(el("div", "sp-late"), pl.lateEnd[0], pl.lateEnd[1]);
      });
      grid.append(lane);
    }
    renderDet(cal, sp, tickets, today);
  }

  function renderDet(cal, sp, tickets, today) {
    const host = $("spDet"); host.textContent = "";
    const t = tickets.find(x => x.key === selKey);
    if (!t) { host.append(el("div", "hint", "Click a ticket to see details.")); return; }
    const pl = planFor(cal, sp, t, today);
    const name = d => { if (d >= cal.n) return `${half(d - cal.n)}d after sprint end`; if (d < 0) return "before the sprint"; return dayLabel(cal.all[Math.floor(d)], false); };
    const box = el("div", "det");
    const ttl = el("div", "ttl");
    const a = el("a", null, t.key); a.href = `https://${App.config.jiraSite}/browse/${t.key}`; a.target = "_blank"; a.rel = "noopener";
    ttl.append(a, el("h4", null, t.summary)); box.append(ttl);
    const f = (k, v) => { const x = el("div", "f"); x.append(el("span", null, k)); x.append(v instanceof Node ? v : el("strong", null, v)); box.append(x); };
    f("Status", el("span", "pill " + statusClass(t.status), t.status));
    f("Assignee", personName(t.who));
    f("Estimate", t.estH == null ? "None" : `${half(t.estH / App.config.clock.hoursPerDay)}d`);
    f("Planned", pl ? `${name(pl.start)} → ${name(pl.end - 0.01)} (${pl.days}d)` : "Not scheduled");
    const clock = t.clock && !t.clock.error ? t.clock : null;
    if (clock?.start) f("Moved to In Progress", name(posOf(cal, clock.start)));
    if (clock?.end) f("Deployed / Done", name(posOf(cal, clock.end)));
    if (pl?.lateStart) box.append(el("div", "sp-warn", `Planned to start ${name(pl.start)} but still in ${t.status} (${half(today - pl.start)}d late).`));
    if (pl?.lateEnd && !isStatus(t.status, DONE())) box.append(el("div", "sp-warn", `Planned to be deployed by ${name(pl.end - 0.01)}; still ${t.status} (${half(pl.lateEnd[1] - pl.lateEnd[0])}d late).`));
    if (pl?.lateEnd && isStatus(t.status, DONE())) box.append(el("div", "sp-warn", `Finished ${half(pl.lateEnd[1] - pl.lateEnd[0])}d after the planned end.`));
    if (pl) {
      const w = el("div", "f"), b = el("button", "btn sm", "Unschedule"); b.type = "button";
      b.onclick = () => commit(x => { delete x.placed[sp.id]?.[t.key]; });
      w.append(b); box.append(w);
    }
    host.append(box);
  }

  // Late stripes count as taken space so they don't hide under another ticket.
  const laneItems = (cal, sp, tickets, pid, today, skip) => tickets.filter(t => t.who === pid && t.key !== skip && placedFor(sp)?.[t.key]).map(t => {
    const pl = planFor(cal, sp, t, today);
    return { key: t.key, t, pl, start: pl.start, end: Math.max(pl.end, pl.lateStart?.[1] ?? 0, pl.lateEnd?.[1] ?? 0) };
  });
  const estDays = t => t.estH != null ? Math.max(0.5, half(t.estH / App.config.clock.hoursPerDay)) : 1;

  function dayAt(lane, clientX, cal) {
    const x = clientX - lane.getBoundingClientRect().left;
    const d = x <= cal.n * DAY_W ? x / DAY_W : cal.n + (x - cal.n * DAY_W) / EXTRA_W;
    return Math.max(0, Math.min(cal.all.length - 0.5, Math.round(d * 2) / 2));
  }

  function dragStart(d) {
    if (!d.resize) return;
    resizing = true;
    doc = structuredClone({ placed: {}, off: {}, ...(doc || {}) });
    d.before = structuredClone(doc);
    const sp = currentSprint();
    if (sp && !doc.placed[sp.id]) doc.placed[sp.id] = structuredClone(finalizedFor(sp) || {});
  }
  const target = (x, y) => { const t = document.elementFromPoint(x, y); return { lane: t?.closest("#sec-sprint .sp-lane"), tray: t?.closest("#spTray") }; };
  const clearOver = () => clearDropMarks("#sec-sprint", "#spTray");

  function dragMove(e, d) {
    const sp = currentSprint(); if (!sp) return;
    if (d.resize) {
      const cal = calendar(sp);
      const lane = $("spGrid").querySelector(`.sp-lane[data-person="${d.t.who}"]`), pl = placedFor(sp)?.[d.t.key];
      if (!lane || !pl) return;
      const endDay = Math.max(pl.start + 0.5, dayAt(lane, e.clientX, cal) + 0.5);
      const len = Math.max(0.5, half(workBetween(cal, d.t.who, pl.start, endDay)));
      if (len !== pl.days) { d.pending = len; doc.placed[sp.id][d.t.key] = { ...pl, days: len }; render(); }
      return;
    }
    clearOver();
    const tg = target(e.clientX, e.clientY); (tg.lane || tg.tray)?.classList.add("over");
    const lane = tg.lane && $("spGrid").querySelector(`.sp-lane[data-person="${d.t.who}"]`);
    if (lane) {
      const cal = calendar(sp), today = posOf(cal, new Date()), start = dayAt(lane, e.clientX - d.gx, cal), days = placedFor(sp)?.[d.t.key]?.days ?? estDays(d.t);
      dropShadow(lane, laneItems(cal, sp, sprintTickets(sp), d.t.who, today, d.t.key), { key: d.t.key, start, end: addWork(cal, d.t.who, start, days) }, days, x => x <= cal.n ? x * DAY_W : cal.n * DAY_W + (x - cal.n) * EXTRA_W, cal.all.length, ROW_H, SPAD);
    }
  }

  function dragDrop(e, d) {
    clearOver();
    const sp = currentSprint();
    if (!sp) return;
    selKey = d.t.key;
    if (d.resize) { resizing = false; if (d.pending != null) commit(x => { x.placed[sp.id][d.t.key].days = d.pending; }, "Ticket resized", d.before); return; }
    const tg = target(e.clientX, e.clientY);
    if (tg.lane) {
      const cal = calendar(sp);
      const lane = $("spGrid").querySelector(`.sp-lane[data-person="${d.t.who}"]`);
      const start = dayAt(lane, e.clientX - d.gx, cal);
      const est = estDays(d.t);
      commit(x => { x.placed[sp.id] = x.placed[sp.id] || {}; x.placed[sp.id][d.t.key] = { start, days: x.placed[sp.id][d.t.key]?.days ?? est }; }, "Ticket moved");
    } else if (tg.tray) commit(x => { delete x.placed[sp.id]?.[d.t.key]; }, "Ticket unscheduled");
    else render();
  }

  function key(e, t) {
    if (e.key === "Enter") { selKey = t.key; render(); return; }
    const sp = currentSprint(), pl = sp && placedFor(sp)?.[t.key];
    if (!pl || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const delta = e.key === "ArrowLeft" ? -0.5 : 0.5, max = calendar(sp).all.length - 0.5;
    selKey = t.key;
    commit(x => { const p = x.placed[sp.id][t.key]; p.start = Math.max(0, Math.min(max, p.start + delta)); });
    $("spGrid").querySelector(`.sp-tk[data-key="${t.key}"]`)?.focus();
  }

  function attach(col) {
    col.doc("sprintplan").onSnapshot(s => { docLoaded = true; if (resizing) return; doc = s.exists ? s.data() : null; render(); emit(); }, () => showErr("Sprint plan stopped syncing. Reload the page."));
  }

  function init() {
    App.cacheParts.daysOff = {
      get: () => off.at ? { at: off.at, events: off.events, onCall: off.onCall, to: off.to } : null,
      set: v => { if (!off.at && v.onCall && v.to) { off.events = v.events; off.onCall = v.onCall; off.to = v.to; off.at = v.at; render(); } },
    };
    if (App.userCol) attach(App.userCol); else App.storeReady.push(attach);
    App.refreshers.push({ run: loadOff, last: () => off.at, busy: () => off.status === "loading", active: visible, every: () => App.config.refreshMinutes.daysOff * 60000 });
    App.listeners.push(() => { render(); if (visible()) ensureOff(); });
  }

  // Load days off and on-call if never loaded, or if the loaded range doesn't reach the dates on screen (e.g. Sprint plan's next sprint).
  function ensureOff(until = null) {
    if (!App.mcp || off.status === "loading" || !currentSprint()) return;
    if (!off.at || (until && (!off.to || new Date(off.to) < until))) loadOff();
  }

  function onShow() {
    render();
    ensureOff();
  }

  function lateness(key) {
    const sp = currentSprint();
    if (!sp) return null;
    const t = sprintTickets(sp).find(x => x.key === key);
    if (!t) return null;
    const cal = calendar(sp), today = posOf(cal, new Date());
    const pl = planFor(cal, sp, t, today);
    if (!pl) return { unplaced: true };
    const name = d => d >= cal.n ? `${half(d - cal.n)}d after sprint end` : d < 0 ? "before the sprint" : dayLabel(cal.all[Math.floor(d)], false);
    return { lateStart: !!pl.lateStart, lateEnd: !!pl.lateEnd && !isStatus(t.status, DONE()), plannedStart: name(pl.start), plannedEnd: name(pl.end - 0.01) };
  }

  // Finalize writes directly (not through the undoable queue) so the caller can await it and roll back on failure.
  async function setFinalized(startIso, placed) {
    const prev = doc ? structuredClone(doc) : null;
    const next = structuredClone({ placed: {}, off: {}, ...(doc || {}) });
    next.finalized = { startIso, placed, at: Date.now() };
    const sp = currentSprint();
    if (sp && finalizedFor(sp, next)) delete next.placed[sp.id];
    next.rev = newRev();
    await App.userCol.doc("sprintplan").set(next);
    doc = next; render();
    return prev;
  }
  async function restoreDoc(prev) {
    const data = prev ? { ...structuredClone(prev), rev: newRev() } : null;
    if (data) await App.userCol.doc("sprintplan").set(data); else await App.userCol.doc("sprintplan").delete();
    doc = data; render();
  }

  return { init, onShow, lateness, currentSprint, ensureOff, offOn, onCallOn, offButton, calOffFor, onCallLayer, setFinalized, restoreDoc, placedNow: () => { const sp = currentSprint(); return sp ? structuredClone(placedFor(sp) || {}) : {}; }, finalized: () => doc?.finalized || null, loaded: () => docLoaded };
})();
