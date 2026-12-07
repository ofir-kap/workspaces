const App = {
  config: null,
  mcp: null,
  prefsDoc: null,
  state: {
    jira: { status: "idle", error: null, at: null, issues: [] },
    calendar: { status: "idle", error: null, at: null, events: [], range: null },
    notes: { status: "loading", error: null, items: [] },
    prefs: { order: null },
  },
  listeners: [],
  storeReady: [],
  refreshers: [],
  userCol: null,
  changelogCache: new Map(),
  coolUntil: 0,
  cacheParts: {},
};

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
let emitQueued = false;
const emit = () => {
  if (emitQueued) return;
  emitQueued = true;
  requestAnimationFrame(() => { emitQueued = false; App.listeners.forEach(fn => fn()); });
};
function linkify(node, text) {
  const re = /\b([A-Z][A-Z0-9]+-\d+)\b/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    node.append(document.createTextNode(text.slice(last, m.index)));
    const a = el("a", "jk", m[1]); a.href = `https://${App.config.jiraSite}/browse/${m[1]}`; a.target = "_blank"; a.rel = "noopener";
    a.addEventListener("pointerdown", e => e.stopPropagation());
    node.append(a); last = m.index + m[1].length;
  }
  node.append(document.createTextNode(text.slice(last)));
}

// Click-to-edit text with Jira links when not editing; while editing, views skip redraws so typing isn't wiped.
function editableText(text, onCommit, { cls = "etext", mention = null } = {}) {
  const span = el("span", cls);
  linkify(span, text);
  span.title = "Click to edit";
  let editing = false;
  const show = () => { span.textContent = ""; linkify(span, text); };
  span.onclick = e => {
    if (e.target.closest("a") || editing) return;
    editing = true; App.editingText = true;
    span.textContent = text;
    try { span.contentEditable = "plaintext-only"; } catch (err) { span.contentEditable = "true"; }
    if (mention && !span.dataset.mention) { Mention.attach(span, mention); span.dataset.mention = "1"; }
    span.focus();
    const r = document.createRange(); r.selectNodeContents(span); r.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  };
  span.onkeydown = e => {
    if (!editing) return;
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); span.blur(); }
    if (e.key === "Escape") { span.textContent = text; span.blur(); }
  };
  span.onblur = () => {
    if (!editing) return;
    editing = false; App.editingText = false; span.contentEditable = "false";
    const v = span.textContent.replace(/\s+/g, " ").trim();
    if (v && v !== text) onCommit(v); else { show(); emit(); }
  };
  return span;
}

// Timeline rows: sorted by start, each item goes on the first row that's free by then.
function packRows(items) {
  const ends = [], rows = new Map();
  for (const it of [...items].sort((a, b) => a.start - b.start)) {
    let r = ends.findIndex(e => e <= it.start + 1e-9);
    if (r < 0) r = ends.length;
    ends[r] = it.end; rows.set(it.key, r);
  }
  return { rows, count: Math.max(1, ends.length) };
}

// Dashed outline of where a dragged ticket would land; grows the lane while previewing if it needs a new row.
function dropShadow(lane, others, item, days, xOf, n, rowH, pad) {
  const { rows, count } = packRows([...others, item]);
  const sh = el("div", "pl-shadow", fmtDays(days)), e0 = Math.min(item.end, n);
  sh.style.left = xOf(item.start) + "px"; sh.style.width = Math.max(14, xOf(e0) - xOf(item.start)) + "px"; sh.style.top = pad + rows.get(item.key) * rowH + "px";
  const need = count * rowH + pad + 6;
  if (need > lane.offsetHeight) { lane.dataset.h = lane.style.height; lane.style.height = lane.previousElementSibling.style.height = need + "px"; }
  lane.append(sh);
}
function clearDropMarks(scope, tray) {
  document.querySelectorAll(`${scope} .sp-lane.over, ${tray}.over`).forEach(n => n.classList.remove("over"));
  document.querySelectorAll(`${scope} .pl-shadow`).forEach(n => { const lane = n.parentNode; n.remove(); if (lane.dataset.h != null) { lane.style.height = lane.previousElementSibling.style.height = lane.dataset.h; delete lane.dataset.h; } });
}

// Instant hover tooltip for [data-tip]; native titles are unreliable inside the artifact frame and reset whenever the timeline redraws.
(() => {
  let tip = null, host = null;
  const hide = () => { tip?.remove(); tip = null; host = null; };
  document.addEventListener("pointerover", e => {
    const t = e.target.closest?.("[data-tip]");
    if (t === host) return;
    hide();
    if (!t || Drag.active() || e.pointerType === "touch") return;
    host = t; tip = el("div", "tip", t.dataset.tip);
    tip.style.left = tip.style.top = "0px";
    document.body.append(tip);
    const o = tip.getBoundingClientRect(), r = t.getBoundingClientRect(), w = o.width, h = o.height;
    const x = Math.max(8, Math.min(innerWidth - w - 8, r.left)), y = r.bottom + 6 + h > innerHeight ? r.top - h - 6 : r.bottom + 6;
    tip.style.left = x - o.left + "px"; tip.style.top = y - o.top + "px";
  });
  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("scroll", hide, true);
  new MutationObserver(() => { if (host && !host.isConnected) hide(); }).observe(document.body, { childList: true, subtree: true });
})();

// Timeline bars show the title as the Jira link. Drag opens it on a press that didn't drag, because a click on the bar
// can redraw the timeline before the browser's own click lands; keyboard activation still uses the native link.
function ticketLink(key, text) {
  const a = el("a", "tl", text); a.href = `https://${App.config.jiraSite}/browse/${key}`; a.target = "_blank"; a.rel = "noopener"; a.draggable = false;
  a.addEventListener("click", e => { if (e.detail) e.preventDefault(); });
  return a;
}

// One drag-and-drop engine for tabs, sprint bars and board cards. Touch needs a short press first so pages still scroll.
const Drag = (() => {
  let d = null;
  function start(e, opts) {
    if (e.button > 0 || e.target.isContentEditable) return;
    const r = opts.node.getBoundingClientRect();
    d = { ...opts, link: e.target.closest?.("a.tl")?.href, x: e.clientX, y: e.clientY, gx: e.clientX - r.left, gy: e.clientY - r.top, active: false, touch: e.pointerType === "touch" };
    if (d.touch) d.timer = setTimeout(() => { if (d) begin(); }, 300);
  }
  function begin() {
    d.active = true;
    if (d.ghost !== false) {
      const g = d.node.cloneNode(true); g.classList.add("ghost");
      const r = d.node.getBoundingClientRect(); g.style.width = r.width + "px"; g.style.height = r.height + "px";
      g.style.left = g.style.top = "0px"; g.style.margin = "0";
      document.body.append(g); d.ghostEl = g; d.node.style.opacity = ".35";
      // The page may sit inside a transformed or offset frame, which shifts position:fixed; measure where 0,0 really lands.
      const o = g.getBoundingClientRect(); d.ox = o.left; d.oy = o.top;
    }
    navigator.vibrate?.(10);
    d.onStart?.(d);
  }
  function end(e, drop) {
    const cur = d; d = null;
    clearTimeout(cur.timer);
    if (!cur.active) { if (drop && cur.link) window.open(cur.link, "_blank", "noopener"); if (drop) cur.onClick?.(e, cur); return; }
    cur.ghostEl?.remove(); cur.node.style.opacity = "";
    cur.justDragged = true; 
    if (drop) cur.onDrop?.(e, cur); else cur.onCancel?.(cur);
  }
  document.addEventListener("pointermove", e => {
    if (!d) return;
    if (!d.active) {
      const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5;
      if (d.touch) { if (moved) { clearTimeout(d.timer); d = null; } return; }
      if (!moved) return;
      begin();
    }
    if (d.ghostEl) { d.ghostEl.style.left = e.clientX - d.gx - d.ox + "px"; d.ghostEl.style.top = e.clientY - d.gy - d.oy + "px"; }
    d.onMove?.(e, d);
  });
  document.addEventListener("pointerup", e => { if (d) end(e, true); });
  document.addEventListener("pointercancel", e => { if (d) end(e, false); });
  document.addEventListener("touchmove", e => { if (d?.active) e.preventDefault(); }, { passive: false });
  return { start, active: () => !!d?.active };
})();

function tagPicker(note, here, onDone) {
  const box = el("div", "tagpick");
  box.addEventListener("pointerdown", e => e.stopPropagation());
  box.append(el("span", "lbl", note.parentId ? "Send this sub-point to:" : "Also on:"));
  const lists = noteLists(note);
  for (const p of App.config.people.filter(x => x.id !== here && !(note.parentId && x.id === note.person))) {
    const on = lists.includes(p.id);
    const b = el("button", "chip" + (on ? " on" : ""), p.short); b.type = "button"; b.setAttribute("aria-pressed", String(on));
    b.onclick = () => Notes.setLists(note.id, on ? lists.filter(x => x !== p.id) : [...lists, p.id]);
    box.append(b);
  }
  const done = el("button", "btn sm", "Done"); done.type = "button"; done.onclick = onDone;
  box.append(done);
  return box;
}

// Serialised writes for single-document stores (sprint plan, 1:1 preps), with a rev stamp so undo can tell if another device changed it since.
function persister(name, onError) {
  let q = Promise.resolve();
  return data => {
    q = q.then(() => data ? App.userCol.doc(name).set(data) : App.userCol.doc(name).delete())
      .then(() => onError(null))
      .catch(() => onError("Your last change didn't save. Check your connection and try again."));
    return q;
  };
}
const newRev = () => Math.random().toString(36).slice(2, 10);

const fmtTime = t => t ? new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "";
const half = v => Math.round(v * 2) / 2;
const fmtDays = d => half(d) + "d";
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dayLabel = (d, withMonth = true) => d.toLocaleDateString("en-GB", withMonth ? { weekday: "short", day: "numeric", month: "short" } : { weekday: "short", day: "numeric" });
function statusClass(st) {
  const s = String(st).toLowerCase();
  if (App.config.clock.stopStatuses.some(x => x.toLowerCase() === s)) return "s-done";
  return { "in progress": "s-progress", "waiting for review": "s-review", "blocked": "s-blocked" }[s] || "s-design";
}

function errorText(e, server) {
  const name = server || e?.server || "the connector";
  switch (e?.code) {
    case "needs_reauth": return `Reconnect ${name} in claude.ai Settings → Connectors.`;
    case "server_not_connected":
    case "server_not_found": return `Add ${name} in claude.ai Settings → Connectors.`;
    case "selection_required": return `Choose which ${name} connector to use when the page asks.`;
    case "not_in_manifest":
    case "consent_required": return `${name} isn't allowed for this page. Allow it from the page's Permissions menu.`;
    case "blocked_by_policy":
    case "approval_required": return `Your organization's policy blocks ${name} here.`;
    case "not_granted":
    case "capability_disabled":
    case "capability_removed": return "Connectors aren't available in this view. Open the page on claude.ai.";
    case "tool_error":
      if (rateLimitWait(e) != null) return `${name} is limiting requests right now. Showing the last loaded data; it will update on the next refresh.`;
      return `${name} returned an error: ${e.message || "no details"}`;
    case "server_unavailable": return `${name} didn't answer. Try Refresh in a minute.`;
    default: return `${name} failed (${e?.code || "unknown"}). Try Refresh.`;
  }
}

const reviveClock = c => c && !c.error ? { start: new Date(c.start), end: c.end ? new Date(c.end) : null } : c;

// The last loaded Jira, Calendar and Days Off data is kept privately so a reload shows it at once, before the fresh load answers.
function applyCache(c) {
  if (!c) return;
  const j = App.state.jira, cal = App.state.calendar;
  for (const [k, v] of Object.entries(c.clocks || {})) if (!App.changelogCache.has(k)) App.changelogCache.set(k, { updated: v.updated, clock: reviveClock(v.clock) });
  if (!j.at && c.jira) { j.issues = c.jira.issues.map(i => ({ ...i, sprints: (i.sprintObjs || i.sprints || []).filter(x => typeof x === "object"), clock: reviveClock(i.clock) })); j.at = c.jira.at; j.status = "ok"; }
  if (!cal.at && c.calendar) { cal.events = c.calendar.events; cal.at = c.calendar.at; cal.range = c.calendar.range && { from: new Date(c.calendar.range.from), to: new Date(c.calendar.range.to), sunday: new Date(c.calendar.range.sunday), nextWeek: c.calendar.range.nextWeek }; cal.status = "ok"; }
  for (const [name, part] of Object.entries(App.cacheParts)) if (c[name]) part.set(c[name]);
  emit();
}
let cacheTimer = null, lastCacheBody = "";
function saveCache() {
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => {
    if (!App.userCol) return;
    const j = App.state.jira, cal = App.state.calendar;
    const live = new Set(j.issues.map(i => i.key)), clocks = {};
    for (const [k, v] of App.changelogCache) if (live.has(k)) clocks[k] = v;
    const body = { clocks };
    if (j.at) body.jira = { at: j.at, issues: j.issues };
    if (cal.at) body.calendar = { at: cal.at, events: cal.events, range: cal.range };
    for (const [name, part] of Object.entries(App.cacheParts)) { const v = part.get(); if (v) body[name] = v; }
    const json = JSON.stringify(body), content = json.replace(/"at":\d+/g, "");
    if (content === lastCacheBody) return;
    lastCacheBody = content;
    App.userCol.doc("cache").set(JSON.parse(json)).catch(() => {});
  }, 3000);
}

// Jira's 429 arrives as a tool_error whose message carries "Retry after N seconds".
function rateLimitWait(e) {
  const msg = String(e?.message || "");
  if (e?.code !== "tool_error" || !/\b429\b|too many requests/i.test(msg)) return null;
  const m = msg.match(/retry after (\d+)/i);
  return Math.min(m ? +m[1] : 30, 90) * 1000;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// The Atlassian connector wraps replies in {data} and moves custom fields under fields.customFields; put them back where the page reads them.
function flattenJira(res) {
  if (res && typeof res === "object" && Object.keys(res).length === 1 && res.data && typeof res.data === "object") res = res.data;
  for (const i of res?.issues || (res?.fields ? [res] : [])) {
    for (const f of Object.values(i.fields?.customFields || {})) if (f?.id && !(f.id in i.fields)) i.fields[f.id] = f.value;
  }
  return res;
}

async function call(server, tool, input) {
  const once = async () => {
    if (App.coolUntil > Date.now()) await sleep(App.coolUntil - Date.now());
    const res = (await App.mcp.callTool(server, tool, input, { cache: false })).payload;
    return server === App.config.connectors.jira ? flattenJira(res) : res;
  };
  try {
    return await once();
  } catch (e) {
    const wait = rateLimitWait(e);
    if (wait != null) {
      App.coolUntil = Math.max(App.coolUntil, Date.now() + wait + 1000 + Math.random() * 2000);
      return await once();
    }
    if (!e?.retryable) throw e;
    await sleep(Math.min(e.retryAfterMs || 0, 10000) + 800 + Math.random() * 1200);
    return await once();
  }
}

async function pool(items, size, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => { while (queue.length) await fn(queue.shift()); }));
}

function workDaysBetween(from, to) {
  const wd = App.config.workDays;
  let total = 0, t = new Date(from);
  while (t < to) {
    const next = new Date(t); next.setHours(24, 0, 0, 0);
    const end = next < to ? next : to;
    if (wd.includes(t.getDay())) total += (end - t) / 86400000;
    t = end;
  }
  return total;
}

// Old history entries keep the status name as it was spelled then (e.g. "DEPLOYED"), so match case-insensitively.
const lowerAll = list => list.map(s => s.toLowerCase());
function clockFromHistory(histories, currentStatus) {
  const notStartedStatuses = lowerAll(App.config.clock.notStartedStatuses), stopStatuses = lowerAll(App.config.clock.stopStatuses);
  currentStatus = String(currentStatus).toLowerCase();
  const changes = [];
  for (const h of histories || []) for (const it of h.items || []) if (it.field === "status") changes.push({ at: new Date(h.created), to: String(it.toString).toLowerCase() });
  changes.sort((a, b) => a.at - b.at);
  const start = changes.find(c => !notStartedStatuses.includes(c.to));
  if (!start) return null;
  let end = null;
  if (stopStatuses.includes(currentStatus)) end = changes.find(c => c.at >= start.at && stopStatuses.includes(c.to))?.at || null;
  return { start: start.at, end };
}

async function loadJira() {
  const s = App.state.jira, cfg = App.config, server = cfg.connectors.jira;
  const ids = cfg.people.filter(p => p.jiraAccountId).map(p => `"${p.jiraAccountId}"`).join(", ");
  s.status = "loading"; emit();
  try {
    const issues = [];
    let token;
    for (let page = 0; page < 5; page++) {
      const input = {
        cloudId: cfg.jiraSite,
        jql: `assignee in (${ids}) AND sprint in openSprints() ORDER BY status`,
        fields: ["summary", "status", "assignee", "timeoriginalestimate", "statuscategorychangedate", "customfield_10020", "updated"],
        maxResults: 100,
        view: "full",
        responseContentFormat: "markdown",
      };
      if (token) input.nextPageToken = token;
      const res = await call(server, "searchJiraIssuesUsingJql", input);
      issues.push(...(res?.issues || []));
      if (res?.isLast !== false || !res?.nextPageToken) break;
      token = res.nextPageToken;
    }
    s.issues = issues.map(i => ({
      key: i.key,
      summary: i.fields.summary,
      status: i.fields.status?.name,
      category: i.fields.status?.statusCategory?.key,
      assignee: i.fields.assignee?.accountId,
      estH: i.fields.timeoriginalestimate ? i.fields.timeoriginalestimate / 3600 : null,
      catChanged: i.fields.statuscategorychangedate,
      updated: i.fields.updated,
      sprints: (i.fields.customfield_10020 || []).filter(sp => sp.state === "active"),
      clock: undefined,
    }));
    s.status = "ok"; s.error = null; s.at = Date.now();
    emit();
    await loadClocks();
  } catch (e) {
    s.status = "error"; s.error = errorText(e, server); emit();
  }
}

async function loadClocks() {
  const server = App.config.connectors.jira;
  const need = [];
  for (const iss of App.state.jira.issues) {
    if (iss.category === "new" || lowerAll(App.config.clock.notStartedStatuses).includes(String(iss.status).toLowerCase())) { iss.clock = null; continue; }
    const hit = App.changelogCache.get(iss.key);
    if (hit && hit.updated === iss.updated) iss.clock = hit.clock;
    else need.push(iss);
  }
  emit();
  await pool(need, 2, async iss => {
    try {
      const res = await call(server, "getJiraIssue", { cloudId: App.config.jiraSite, issueIdOrKey: iss.key, expand: "changelog", fields: ["status"], view: "full", responseContentFormat: "markdown" });
      const histories = res?.changelog?.histories || [];
      const clock = clockFromHistory(histories, iss.status);
      if (clock && !clock.end && iss.category === "done") clock.end = iss.catChanged ? new Date(iss.catChanged) : clock.start;
      iss.clock = clock;
      App.changelogCache.set(iss.key, { updated: iss.updated, clock });
    } catch (e) {
      const hit = App.changelogCache.get(iss.key);
      iss.clock = hit ? hit.clock : { error: true };
    }
    emit();
  });
  saveCache();
}

function weekRange(now = new Date()) {
  const day = now.getDay();
  const sunday = new Date(now); sunday.setHours(0, 0, 0, 0);
  sunday.setDate(sunday.getDate() - day + (day >= 5 ? 7 : 0));
  const friday = new Date(sunday); friday.setDate(sunday.getDate() + 5);
  const from = day >= 5 ? sunday : now;
  return { from, to: friday, sunday, nextWeek: day >= 5 };
}

function parseEventsText(text) {
  const events = [];
  for (const block of String(text).split(/\n(?=- )/)) {
    const m = block.match(/^- (.*)$/m);
    if (!m) continue;
    const ev = { title: m[1].trim(), attendees: [] };
    const time = block.match(/^\s*Time:\s*(\S+)\s+-\s+(\S+)/m);
    if (time) { ev.start = time[1]; ev.end = time[2]; }
    const org = block.match(/^\s*Organizer:\s*(\S+)/m);
    if (org) ev.organizer = org[1].toLowerCase();
    const att = block.match(/^\s*Attendees:\s*(.*)$/m);
    if (att) for (const a of att[1].matchAll(/([^\s,()]+@[^\s,()]+)\s*\(([^)]*)\)/g)) {
      const flags = a[2].split(",").map(x => x.trim());
      ev.attendees.push({ email: a[1].toLowerCase(), status: flags[0], self: flags.includes("self") });
    }
    if (ev.start) events.push(ev);
  }
  return events;
}

function normalizeEvents(payload) {
  return parseEventsText(typeof payload === "string" ? payload : JSON.stringify(payload ?? ""));
}

async function loadCalendar() {
  const s = App.state.calendar, server = App.config.connectors.calendar;
  const range = weekRange();
  s.status = "loading"; s.range = range; emit();
  try {
    const payload = await call(server, "list_events", { calendar_id: "primary", time_min: range.from.toISOString(), time_max: range.to.toISOString(), max_results: 100 });
    s.events = normalizeEvents(payload)
      .filter(ev => !ev.attendees.some(a => a.self && a.status === "declined"))
      .sort((a, b) => new Date(a.start) - new Date(b.start));
    s.status = "ok"; s.error = null; s.at = Date.now();
    saveCache();
  } catch (e) {
    s.status = "error"; s.error = errorText(e, server);
  }
  emit();
}

async function initStore() {
  const n = App.state.notes;
  const [db, user] = await Promise.all([claude.use("db"), claude.use("user")]);
  const uid = user ? await user.id() : null;
  if (!db || !uid) { n.status = "error"; n.error = "Notes need you signed in to claude.ai. They aren't available in this view."; emit(); return; }
  const col = db.collection("data/users/" + uid);
  App.userCol = col;
  App.storeReady.forEach(fn => fn(col));
  col.doc("cache").get().then(snap => { if (snap.exists) applyCache(snap.data()); }).catch(() => {});
  try { if (!localStorage.getItem("dfp-plan-cleaned")) { col.doc("plan").delete().then(() => { try { localStorage.setItem("dfp-plan-cleaned", "1"); } catch (e) {} }).catch(() => {}); } } catch (e) {}
  App.prefsDoc = col.doc("prefs");
  col.where("kind", "==", "note").onSnapshot(
    snap => { n.items = snap.docs.map(d => ({ id: d.id, ...d.data() })); n.status = "ok"; n.error = null; emit(); },
    e => { n.status = "error"; n.error = e.code === "revoked" ? "Notes are no longer available in this view." : "Notes stopped syncing. Reload the page."; emit(); }
  );
  App.prefsDoc.onSnapshot(snap => { App.state.prefs.order = snap.exists ? snap.data().order || null : null; emit(); }, () => {});
}

// A note lives in one document; tagging people lists that same document on their tabs, so edits and ticks show everywhere.
const noteLists = n => [n.person, ...(n.tags || [])].filter((v, i, a) => v && a.indexOf(v) === i);
const noteOn = (n, pid) => noteLists(n).includes(pid);
const handleOf = p => p.short.replace(/[^A-Za-z0-9]/g, "");

function extractTags(text) {
  const tags = [];
  const out = text.replace(/(^|\s)@([A-Za-z0-9]+)\b/g, (m, sp, h) => {
    const p = App.config.people.find(x => handleOf(x).toLowerCase() === h.toLowerCase());
    if (!p) return m;
    if (!tags.includes(p.id)) tags.push(p.id);
    return sp;
  }).replace(/\s+/g, " ").trim();
  return { text: out || text, tags };
}

// What shows as a main point on someone's list: their own or tagged notes, plus sub-points tagged with them whose main point isn't on their list (shown as "main – sub").
function topsFor(pid) {
  const items = App.state.notes.items, byId = new Map(items.map(n => [n.id, n]));
  return items.filter(n => noteOn(n, pid) && (!n.parentId || !byId.has(n.parentId) || !noteOn(byId.get(n.parentId), pid)));
}
function parentPrefix(n, pid) {
  if (!n.parentId) return "";
  const parent = App.state.notes.items.find(x => x.id === n.parentId);
  return parent && !noteOn(parent, pid) ? parent.text : "";
}

App.undo = null;
let undoNoteTimer = null;
function paintUndo(text, title, enabled) {
  const b = $("undoBtn");
  if (!b) return;
  $("undoText").textContent = text;
  b.title = title; b.setAttribute("aria-label", title);
  b.disabled = !enabled;
}
function setUndo(label, restore) {
  App.undo = { label, restore };
  clearTimeout(undoNoteTimer);
  paintUndo("Undo", `Undo: ${label} (Ctrl/\u2318+Z)`, true);
}
function clearUndo() { App.undo = null; paintUndo("Undo", "Nothing to undo", false); }
async function runUndo() {
  const u = App.undo;
  if (!u?.restore) return;
  clearUndo();
  try {
    const ok = await u.restore();
    if (ok === false) {
      paintUndo("Can't undo", "It was changed on another device since, so it was left as is", false);
      undoNoteTimer = setTimeout(clearUndo, 4000);
    }
  } catch (e) { Notes.fail(e); }
}

// Each user action gets its own group: the documents it touched, their content before, and the rev it wrote.
// Undo restores only if every document still carries that rev, so a newer change from another device is never overwritten.
const stripDoc = n => { const { id, ...rest } = n; return JSON.parse(JSON.stringify(rest)); };
const noteLookup = id => App.state.notes.items.find(x => x.id === id);
const newGroup = (label, lookup = noteLookup) => ({ label, lookup, before: new Map(), revs: new Map() });
function remember(g, id) {
  if (g.before.has(id)) return;
  const n = g.lookup(id);
  g.before.set(id, n ? stripDoc(n) : null);
}
function write(g, id, fields) {
  remember(g, id);
  const rev = newRev();
  g.revs.set(id, rev);
  return App.userCol.doc(id).update({ ...fields, rev });
}
function finish(g) {
  if (!g.before.size) return;
  setUndo(g.label, async () => {
    for (const [id, rev] of g.revs) if ((g.lookup(id)?.rev ?? null) !== rev) return false;
    await Promise.all([...g.before].map(([id, data]) => data ? App.userCol.doc(id).set(data) : App.userCol.doc(id).delete()));
  });
}
async function inGroup(label, o, fn) {
  const g = o.g || newGroup(o.label || label);
  try { await fn(g); } catch (e) { Notes.fail(e); }
  if (!o.g) finish(g);
}

const Notes = {
  batch: (label, fn) => inGroup(label, {}, fn),
  add: (person, raw, parentId = null, o = {}) => inGroup(parentId ? "Sub-point added" : "Note added", o, async g => {
    const { text, tags } = extractTags(raw);
    const parent = parentId ? App.state.notes.items.find(x => x.id === parentId) : null;
    const owner = parent ? parent.person : person;
    const ref = App.userCol.doc(), rev = newRev();
    remember(g, ref.id); g.revs.set(ref.id, rev);
    await ref.set({ kind: "note", person: owner, tags: tags.filter(t => t !== owner), text, parentId, createdAt: Date.now(), checkedAt: null, rev });
  }),
  // Unchecking a parent only reopens the sub-points it closed itself (same timestamp), not ones ticked earlier.
  setChecked: (id, checked, o = {}) => inGroup(checked ? "Ticked" : "Unticked", o, async g => {
    const items = App.state.notes.items, note = items.find(x => x.id === id);
    const kids = note && !note.parentId ? items.filter(x => x.parentId === id) : [];
    const ts = Date.now(), writes = [[id, checked ? ts : null]];
    for (const k of kids) {
      if (checked && !k.checkedAt) writes.push([k.id, ts]);
      if (!checked && k.checkedAt && k.checkedAt === note.checkedAt) writes.push([k.id, null]);
    }
    await Promise.all(writes.map(([d, v]) => write(g, d, { checkedAt: v })));
  }),
  setLists: (id, lists, o = {}) => inGroup("Tags changed", o, async g => {
    if (lists.length) await write(g, id, { person: lists[0], tags: lists.slice(1) });
  }),
  removeFrom: (id, pid, o = {}) => inGroup("Removed", o, async g => {
    const n = App.state.notes.items.find(x => x.id === id);
    if (!n) return;
    const rest = noteLists(n).filter(x => x !== pid);
    if (n.parentId ? !(n.tags || []).includes(pid) : !rest.length) return Notes.remove(id, { g });
    return Notes.setLists(id, rest, { g });
  }),
  patch: (id, fields, o = {}) => inGroup("Changed", o, g => write(g, id, fields)),
  edit: (id, raw, o = {}) => inGroup("Edited", o, async g => {
    const n = App.state.notes.items.find(x => x.id === id);
    const { text, tags } = extractTags(raw);
    const fields = { text };
    if (n && tags.length) {
      const lists = noteLists(n);
      for (const t of tags) if (!lists.includes(t)) lists.push(t);
      fields.person = lists[0]; fields.tags = lists.slice(1);
    }
    await write(g, id, fields);
  }),
  remove: (id, o = {}) => inGroup("Deleted", o, async g => {
    const ids = [id, ...App.state.notes.items.filter(x => x.parentId === id).map(x => x.id)];
    ids.forEach(d => { remember(g, d); g.revs.set(d, null); });
    await Promise.all(ids.map(d => App.userCol.doc(d).delete()));
  }),
  async saveOrder(order) {
    const prev = App.state.prefs.order;
    try { await App.prefsDoc.set({ order }); setUndo("Tabs reordered", async () => { App.state.prefs.order = prev; emit(); await App.prefsDoc.set({ order: prev || [] }); }); } catch (e) {}
  },
  fail(e) {
    App.state.notes.error = e?.code === "quota_exceeded" ? "Storage is full. Delete some checked notes." : "That change didn't save. Check your connection and try again.";
    emit();
  },
};

// @-suggestions for any text input or inline editor. Picking a name inserts "@Handle"; saving turns handles into tags.
const Mention = (() => {
  let box = null, field = null, items = [], idx = 0, range = null;
  const isCE = f => f.isContentEditable;
  function textBefore(f) {
    if (!isCE(f)) return f.value.slice(0, f.selectionStart);
    const sel = getSelection();
    if (!sel.rangeCount || !f.contains(sel.anchorNode)) return "";
    const r = sel.getRangeAt(0).cloneRange(); r.selectNodeContents(f); r.setEnd(sel.anchorNode, sel.anchorOffset);
    return r.toString();
  }
  function close() { if (box) box.hidden = true; field = null; items = []; }
  function open(f, query, exclude) {
    const q = query.toLowerCase();
    items = App.config.people.filter(p => p.id !== exclude && (handleOf(p).toLowerCase().startsWith(q) || p.name.toLowerCase().split(/\s+/).some(w => w.startsWith(q))));
    if (!items.length) return close();
    field = f; idx = 0; range = query.length;
    if (!box) {
      box = el("div", "mention"); box.setAttribute("role", "listbox"); document.body.append(box);
      box.addEventListener("mousedown", e => e.preventDefault());
      box.addEventListener("pointerdown", e => e.stopPropagation());
    }
    box.textContent = "";
    items.forEach((p, i) => {
      const b = el("button", "mention-i" + (i === idx ? " on" : ""), p.name.replace(" (me)", "")); b.type = "button"; b.setAttribute("role", "option");
      b.append(el("span", "h", "@" + handleOf(p)));
      b.onclick = () => pick(i);
      box.append(b);
    });
    const r = f.getBoundingClientRect();
    box.style.left = Math.min(r.left, innerWidth - 240) + "px";
    box.style.top = Math.min(r.bottom + 4, innerHeight - 40 * items.length - 10) + "px";
    box.hidden = false;
  }
  function pick(i) {
    const p = items[i], f = field;
    if (!p || !f) return;
    const insert = "@" + handleOf(p) + " ";
    if (!isCE(f)) {
      const pos = f.selectionStart, start = pos - range - 1;
      f.value = f.value.slice(0, start) + insert + f.value.slice(pos);
      f.setSelectionRange(start + insert.length, start + insert.length);
      f.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      const sel = getSelection(), node = sel.anchorNode, off = sel.anchorOffset;
      if (node && node.nodeType === 3) {
        node.textContent = node.textContent.slice(0, off - range - 1) + insert + node.textContent.slice(off);
        const r = document.createRange(); r.setStart(node, off - range - 1 + insert.length); r.collapse(true); sel.removeAllRanges(); sel.addRange(r);
      }
    }
    close(); f.focus();
  }
  function attach(f, exclude) {
    const check = () => {
      const m = textBefore(f).match(/(?:^|\s)@([A-Za-z0-9]*)$/);
      if (m) open(f, m[1], exclude()); else if (field === f) close();
    };
    f.addEventListener("input", check);
    f.addEventListener("keyup", e => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") check(); });
    f.addEventListener("keydown", e => {
      if (field !== f || box.hidden) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); e.stopImmediatePropagation(); idx = (idx + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length; [...box.children].forEach((c, i) => c.classList.toggle("on", i === idx)); }
      else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopImmediatePropagation(); pick(idx); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    }, true);
    f.addEventListener("blur", () => setTimeout(() => { if (field === f && document.activeElement !== f) close(); }, 150));
  }
  return { attach, close };
})();

let refreshing = false;
async function refreshAll() {
  if (refreshing || !App.mcp) return;
  refreshing = true; document.body.classList.add("refreshing");
  await Promise.all([loadJira(), loadCalendar(), ...App.refreshers.map(r => r.run())]);
  refreshing = false; document.body.classList.remove("refreshing");
}

function schedule() {
  const mins = App.config.refreshMinutes;
  const due = { jira: mins.jira * 60000, calendar: mins.calendar * 60000 };
  setInterval(() => {
    if (document.hidden || refreshing || !App.mcp) return;
    const now = Date.now();
    if (App.state.jira.status !== "loading" && now - (App.state.jira.at || 0) >= due.jira) loadJira();
    if (App.state.calendar.status !== "loading" && now - (App.state.calendar.at || 0) >= due.calendar) loadCalendar();
    for (const r of App.refreshers) if (r.active() && !r.busy() && now - (r.last() || 0) >= (r.every ? r.every() : due.jira)) r.run();
  }, 30000);
}

function showSection(id) {
  if (!["me", "people", "sprint", "plan", "docs"].includes(id)) id = "me";
  for (const s of ["me", "people", "sprint", "plan", "docs"]) {
    $("sec-" + s).hidden = s !== id;
    document.querySelector(`.secnav a[href="#${s}"]`)?.setAttribute("aria-current", s === id ? "page" : "false");
  }
  try { localStorage.setItem("dfp-section", id); } catch (e) {}
  if (id === "sprint" && typeof Sprint !== "undefined") Sprint.onShow();
  if (id === "docs" && typeof Docs !== "undefined") Docs.onShow();
  if (id === "plan" && typeof Plan !== "undefined") Plan.onShow();
  if (id === "me" && typeof Board !== "undefined") Board.onShow();
  if (id === "people" && typeof People !== "undefined" && App.config) People.refresh();
}

function initSections() {
  let start = location.hash.slice(1);
  if (!start) try { start = localStorage.getItem("dfp-section"); } catch (e) {}
  document.querySelectorAll(".secnav a").forEach(a => a.addEventListener("click", e => { e.preventDefault(); showSection(a.getAttribute("href").slice(1)); }));
  showSection(start);
}

function selfName() { return (App.config.people.find(p => p.self)?.name || "Me").replace(/\s*\(me\)$/, "").split(" ")[0]; }

async function boot() {
  try { App.config = await fetch("config.json", { cache: "no-store" }).then(r => r.json()); }
  catch (e) { document.body.textContent = "Couldn't load config.json."; return; }
  if (App.config.team) { document.querySelector(".brand-l h1").textContent = App.config.team; document.title = `${App.config.team} Workspace`; }
  $("meName").textContent = selfName();
  if (typeof Board !== "undefined") Board.init();
  if (typeof People !== "undefined") People.init();
  if (typeof Sprint !== "undefined") Sprint.init();
  if (typeof Prep !== "undefined") Prep.init();
  if (typeof Docs !== "undefined") Docs.init();
  if (typeof Plan !== "undefined") Plan.init();
  initSections();
  new ResizeObserver(([e]) => document.documentElement.style.setProperty("--bar-h", e.target.offsetHeight + "px")).observe(document.querySelector(".brand"));
  $("refreshAll").onclick = refreshAll;
  $("undoBtn").onclick = runUndo;
  clearUndo();
  document.addEventListener("keydown", e => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.key.toLowerCase() !== "z") return;
    const t = e.target;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    if (App.undo) { e.preventDefault(); runUndo(); }
  });
  initStore();
  App.mcp = await claude.use("mcp");
  if (!App.mcp) {
    const msg = "Connectors aren't available in this view. Open the page on claude.ai.";
    Object.assign(App.state.jira, { status: "error", error: msg });
    Object.assign(App.state.calendar, { status: "error", error: msg });
    emit(); return;
  }
  if (typeof Sprint !== "undefined" && !$("sec-sprint").hidden) Sprint.onShow();
  await Promise.all([loadJira(), loadCalendar()]);
  schedule();
}

boot();
