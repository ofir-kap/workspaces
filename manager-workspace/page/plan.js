// Sprint plan: plan the NEXT sprint from a hand-picked bucket of Jira tickets, then Finalize:
// add the tickets to the active Jira sprint (Jira carries open tickets into the next one when it closes),
// hand the timeline to Current sprint, and announce it in Slack. Any failed write rolls everything back.
const Plan = (() => {
  const DAY_W = 92, EXTRA = 3, EXTRA_W = 64, ROW_H = 36, SPAD = 26;
  const DOC = "nextplan";
  let doc = null, loaded = false, info = new Map(), missing = new Map(), jira = { status: "idle", at: null, error: null }, resizing = false, notice = null, busy = null;
  const visible = () => !$("sec-plan").hidden;
  const cfg = () => App.config.sprint;
  const dayOf = v => { const d = new Date(v); d.setHours(0, 0, 0, 0); return d; };
  const parseIso = s => { const [y, m, d] = s.slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d); };
  const isWork = d => App.config.workDays.includes(d.getDay());
  const person = id => App.config.people.find(p => p.id === id);
  const ddmm = d => `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;

  function calendar() {
    const sp = Sprint.currentSprint();
    if (!sp) return null;
    const len = Math.max(7, Math.round((dayOf(sp.endDate) - dayOf(sp.startDate)) / 864e5));
    // Planning only moves past the active sprint once its plan is finalized; until both stores load we can't tell, so show nothing.
    if (!loaded || !Sprint.loaded()) return null;
    const near = (k, d) => Math.abs(parseIso(k) - d) <= 2 * 864e5;
    const curStart = dayOf(sp.startDate), f = Sprint.finalized()?.startIso;
    const current = !f || parseIso(f) < curStart && !near(f, curStart);
    const start = current ? (Object.keys(doc?.plans || {}).map(parseIso).find(d => Math.abs(d - curStart) <= 2 * 864e5) || curStart) : dayOf(sp.endDate);
    const end = new Date(start); end.setDate(end.getDate() + len);
    const days = [];
    for (let d = new Date(start); d < end; d.setDate(d.getDate() + 1)) if (isWork(d)) days.push(new Date(d));
    const extra = [];
    for (let d = new Date(days[days.length - 1] || start); extra.length < EXTRA;) { d.setDate(d.getDate() + 1); if (isWork(d)) extra.push(new Date(d)); }
    return { sp, current, start, end, startIso: iso(start), days, all: days.concat(extra), n: days.length };
  }

  const bucket = () => doc?.bucket || [];
  const placedIn = (cal, d = doc) => d?.plans?.[cal.startIso]?.placed || {};
  const offAt = (cal, pid, i) => cal.all[i] ? Sprint.offOn(pid, iso(cal.all[i])) : 0;
  function addWork(cal, pid, pos, amount) {
    let left = Math.max(amount, 0.25);
    for (let guard = 0; guard < 400 && left > 1e-9; guard++) {
      const i = Math.floor(pos + 1e-9), cap = 1 - offAt(cal, pid, i), room = (i + 1 - pos) * cap;
      if (room >= left) return pos + left / (cap || 1);
      left -= room; pos = i + 1;
    }
    return pos;
  }
  function workBetween(cal, pid, a, b) {
    let t = 0;
    for (let i = Math.floor(a); i < Math.ceil(b); i++) t += (Math.min(b, i + 1) - Math.max(a, i)) * (1 - offAt(cal, pid, i));
    return t;
  }

  // An empty list means plannable; `pending` means Jira hasn't answered for this key yet.
  function blockReasons(key) {
    const t = info.get(key);
    if (!t) return missing.has(key) ? [missing.get(key)] : Object.assign([], { pending: true });
    const r = [];
    if (!t.assignee) r.push("No assignee");
    else if (!t.who) r.push(`Assigned to ${t.assigneeName}, who isn't on this plan`);
    if (t.estH == null) r.push("No time estimate");
    return r;
  }
  const wantedKeys = () => { const cal = calendar(); return [...new Set([...bucket(), ...(cal ? Object.keys(placedIn(cal)) : [])])]; };
  const unresolved = () => wantedKeys().filter(k => !info.has(k) && !missing.has(k));

  const persist = data => App.userCol.doc(DOC).set(data);
  function commit(mutate, label, before = null) {
    const prev = before || structuredClone({ bucket: [], plans: {}, ...(doc || {}) });
    const next = structuredClone(prev);
    mutate(next);
    next.rev = newRev();
    doc = next; render();
    if (!App.userCol) return;
    persist(next).catch(() => { notice = { kind: "err", text: "Your last change didn't save. Check your connection and try again." }; render(); });
    if (label) setUndo(label, async () => { if (doc?.rev !== next.rev) return false; commit(x => { x.bucket = prev.bucket; x.plans = prev.plans; }, null); });
  }

  async function loadTickets() {
    const keys = wantedKeys();
    if (!App.mcp || !keys.length || jira.status === "loading") { render(); return; }
    jira.status = "loading"; render();
    const server = App.config.connectors.jira, fields = ["summary", "status", "assignee", "timeoriginalestimate", "customfield_10020"];
    const ids = new Map(App.config.people.filter(p => cfg().people.includes(p.id) && p.jiraAccountId).map(p => [p.jiraAccountId, p.id]));
    const toInfo = i => ({
      key: i.key, summary: i.fields.summary, status: i.fields.status?.name,
      assignee: i.fields.assignee?.accountId || null, assigneeName: i.fields.assignee?.displayName || "",
      who: ids.get(i.fields.assignee?.accountId) || null,
      estH: i.fields.timeoriginalestimate ? i.fields.timeoriginalestimate / 3600 : null,
      openSprints: (i.fields.customfield_10020 || []).filter(s => s.state === "active" || s.state === "future").map(s => s.id),
    });
    const fatal = e => e?.code !== "tool_error" || rateLimitWait(e) != null;
    const next = new Map(), nextMissing = new Map();
    try {
      try {
        for (let i = 0; i < keys.length; i += 100) {
          const res = await call(server, "searchJiraIssuesUsingJql", { cloudId: App.config.jiraSite, jql: `key in (${keys.slice(i, i + 100).join(", ")})`, fields, maxResults: 100, view: "full", responseContentFormat: "markdown" });
          for (const issue of res?.issues || []) next.set(issue.key, toInfo(issue));
        }
      } catch (e) {
        if (fatal(e)) throw e;
      }
      // The search fails as a whole on one bad key and skips moved tickets, so look up the rest one by one.
      await pool(keys.filter(k => !next.has(k)), 2, async k => {
        try {
          const issue = await call(server, "getJiraIssue", { cloudId: App.config.jiraSite, issueIdOrKey: k, fields, view: "full", responseContentFormat: "markdown" });
          if (issue?.fields) next.set(k, toInfo({ ...issue, key: k })); else nextMissing.set(k, "Not found in Jira");
        } catch (err) {
          if (fatal(err)) throw err;
          const msg = String(err?.message || "");
          nextMissing.set(k, /\b404\b|does not exist|not found|permission/i.test(msg) ? "Not found in Jira (or no access)" : `Couldn't load from Jira: ${msg || "unknown error"}`);
        }
      });
      info = next; missing = nextMissing; jira.status = "ok"; jira.error = null; jira.at = Date.now();
    } catch (e) {
      jira.status = "error"; jira.error = errorText(e, server);
    }
    if (jira.status === "ok" && unresolved().length) return loadTickets();
    render();
  }

  function addKeys(raw) {
    const keys = [...new Set((raw.toUpperCase().match(/\b[A-Z][A-Z0-9]+-\d+\b/g) || []))];
    if (!keys.length) { notice = { kind: "err", text: "No Jira keys found. Paste keys like RND-12345 or Jira links." }; render(); return; }
    const cal = calendar(), placed = cal ? placedIn(cal) : {};
    const fresh = keys.filter(k => !bucket().includes(k) && !placed[k]);
    const skipped = keys.length - fresh.length;
    notice = skipped ? { kind: "info", text: `${skipped} already in the bucket or on the timeline.` } : null;
    if (fresh.length) { commit(x => { x.bucket = [...x.bucket, ...fresh]; }, fresh.length > 1 ? `${fresh.length} tickets added` : "Ticket added"); loadTickets(); }
    else render();
  }

  function card(key, onTimeline) {
    const t = info.get(key), reasons = blockReasons(key), ok = !reasons.length && t;
    const d = el("div", "sp-tk pl-card " + (t ? statusClass(t.status) : "s-design") + (ok || reasons.pending ? "" : " blocked")); d.dataset.key = key;
    const a = el("a", "jk", key); a.href = `https://${App.config.jiraSite}/browse/${key}`; a.target = "_blank"; a.rel = "noopener";
    a.addEventListener("pointerdown", e => e.stopPropagation());
    const sum = t ? t.summary : reasons.pending ? (jira.status === "error" ? "Couldn't reach Jira" : "Loading…") : "";
    if (onTimeline) d.append(t ? ticketLink(key, t.summary) : a); else d.append(a, el("span", "pl-sum", sum));
    if (!onTimeline) {
      const meta = el("div", "pl-meta");
      if (t) meta.append(el("span", null, (person(t.who)?.short || t.assigneeName || "Unassigned") + (t.estH != null ? ` · Est ${fmtDays(t.estH / App.config.clock.hoursPerDay)}` : "")));
      for (const r of reasons) meta.append(el("span", "pl-why", r));
      d.append(meta);
      const rm = el("button", "pl-rm", "×"); rm.type = "button"; rm.title = "Remove from bucket"; rm.setAttribute("aria-label", "Remove " + key);
      rm.addEventListener("pointerdown", e => e.stopPropagation());
      rm.onclick = () => commit(x => { x.bucket = x.bucket.filter(k => k !== key); }, "Ticket removed");
      d.append(rm);
    }
    d.dataset.tip = t ? `${key} · ${t.summary}` + (ok ? "" : "\n" + reasons.join(" · ")) : `${key}\n` + (reasons.pending ? "Waiting for Jira" : reasons.join(" · "));
    if (ok) d.addEventListener("pointerdown", e => {
      const resize = e.target.classList.contains("grip");
      Drag.start(e, { node: d, key, who: t.who, resize, ghost: !resize, onStart: dragStart, onMove: dragMove, onDrop: dragDrop, onCancel: () => { resizing = false; clearOver(); render(); } });
    });
    return d;
  }

  const laneItems = (cal, pid, skip) => Object.entries(placedIn(cal))
    .filter(([k, pl]) => k !== skip && (info.get(k)?.who === pid || (!info.get(k) && pl.who === pid)))
    .map(([k, pl]) => ({ key: k, start: pl.start, end: addWork(cal, pid, pl.start, pl.days) }));
  const xOfCal = cal => d => d <= cal.n ? d * DAY_W : cal.n * DAY_W + (d - cal.n) * EXTRA_W;

  function render() {
    if (!visible() || !App.config || (Drag.active() && !resizing)) return;
    const cal = calendar();
    $("plNotice").hidden = !notice; $("plNotice").textContent = notice?.text || ""; $("plNotice").className = "notice" + (notice?.kind === "info" ? " info" : "");
    $("plAsof").textContent = jira.at && bucket().length + (cal ? Object.keys(placedIn(cal)).length : 0) ? `Jira · as of ${fmtTime(jira.at)}` : "";
    const tray = $("plTray"), grid = $("plGrid");
    tray.textContent = ""; grid.textContent = "";
    if (!cal) { $("plTitle").textContent = "Sprint plan"; tray.append(el("div", "empty", App.state.jira.status === "error" ? App.state.jira.error : "Loading…")); $("plFinalize").disabled = true; $("plSkip").hidden = true; return; }
    $("plTitle").textContent = `${cal.current ? "Current sprint (not finalized yet)" : "Next sprint"} · ${ddmm(cal.start)} – ${ddmm(cal.end)}`;
    const placed = placedIn(cal);
    if (!bucket().length) tray.append(el("div", "empty", "Paste Jira keys or links above to add tickets."));
    for (const k of bucket()) tray.append(card(k, false));
    if (jira.status === "error") tray.append(el("div", "empty err", jira.error));
    $("plFinalize").disabled = !Object.keys(placed).length || !!busy;
    $("plSkip").hidden = !cal.current; $("plSkip").disabled = !!busy;
    if (!skipArmed) $("plSkip").textContent = "Skip to next sprint";

    const n = cal.all.length, colsTpl = `repeat(${cal.n}, ${DAY_W}px) repeat(${n - cal.n}, ${EXTRA_W}px)`;
    const xOf = xOfCal(cal);
    grid.style.gridTemplateColumns = `150px ${colsTpl}`;
    grid.append(el("div", "sp-lab"));
    cal.all.forEach((d, i) => {
      const h = el("div", "sp-hdr" + (i >= cal.n ? " after" : ""));
      if (i === cal.n) h.append(el("span", "aft", "After sprint end"));
      h.append(el("b", null, dayLabel(d, false)));
      grid.append(h);
    });
    for (const pid of cfg().people) {
      const items = laneItems(cal, pid), { rows, count } = packRows(items);
      const h = count * ROW_H + SPAD + 6;
      const lab = el("div", "sp-lab"); lab.style.height = h + "px"; lab.append(el("span", "nm", person(pid)?.name || pid)); grid.append(lab);
      const lane = el("div", "sp-lane"); lane.dataset.person = pid; lane.style.gridColumn = `2 / span ${n}`; lane.style.height = h + "px";
      const cols = el("div", "sp-cols"); cols.style.gridTemplateColumns = colsTpl;
      for (let i = 0; i < n; i++) cols.append(el("i"));
      lane.append(cols);
      for (let i = 0; i < n; i++) {
        const amt = offAt(cal, pid, i);
        if (!amt) continue;
        const o = el("div", "sp-off"); o.style.left = xOf(i) + "px"; o.style.width = (xOf(i + 1) - xOf(i)) * amt + "px"; lane.append(o);
      }
      Sprint.onCallLayer(lane, cal, xOf, pid);
      const strip = el("div", "sp-strip"); strip.style.gridTemplateColumns = colsTpl;
      for (let i = 0; i < n; i++) { const b = Sprint.offButton(pid, iso(cal.all[i])); b.addEventListener("click", () => setTimeout(render, 0)); strip.append(b); }
      lane.append(strip);
      const en = el("div", "sp-end"); en.style.left = xOf(cal.n) + "px"; lane.append(en);
      items.forEach(({ key: k, end }) => {
        const pl = placed[k], row = rows.get(k);
        const bar = card(k, true);
        const grip = el("span", "grip"); grip.setAttribute("aria-hidden", "true"); bar.append(grip);
        bar.append(el("span", "pl-days", fmtDays(pl.days)));
        const s0 = Math.max(pl.start, 0), e0 = Math.min(end, n);
        bar.style.left = xOf(s0) + "px"; bar.style.width = Math.max(14, xOf(e0) - xOf(s0)) + "px"; bar.style.top = SPAD + row * ROW_H + "px";
        lane.append(bar);
      });
      grid.append(lane);
    }
  }

  function dayAt(lane, clientX, cal) {
    const x = clientX - lane.getBoundingClientRect().left;
    const d = x <= cal.n * DAY_W ? x / DAY_W : cal.n + (x - cal.n * DAY_W) / EXTRA_W;
    return Math.max(0, Math.min(cal.all.length - 0.5, Math.round(d * 2) / 2));
  }
  const target = (x, y) => { const t = document.elementFromPoint(x, y); return { lane: t?.closest("#sec-plan .sp-lane"), tray: t?.closest("#plTray") }; };
  const clearOver = () => clearDropMarks("#sec-plan", "#plTray");
  const dropDays = key => placedIn(calendar())[key]?.days ?? Math.max(0.5, half((info.get(key)?.estH || 8) / App.config.clock.hoursPerDay));
  function showShadow(e, d, cal) {
    const lane = $("plGrid").querySelector(`.sp-lane[data-person="${d.who}"]`); if (!lane) return;
    const start = dayAt(lane, e.clientX - d.gx, cal), days = dropDays(d.key);
    dropShadow(lane, laneItems(cal, d.who, d.key), { key: d.key, start, end: addWork(cal, d.who, start, days) }, days, xOfCal(cal), cal.all.length, ROW_H, SPAD);
  }
  function dragStart(d) {
    if (!d.resize) return;
    resizing = true;
    d.before = structuredClone({ bucket: [], plans: {}, ...(doc || {}) });
    doc = structuredClone(d.before);
  }
  function dragMove(e, d) {
    const cal = calendar(); if (!cal) return;
    if (d.resize) {
      const lane = $("plGrid").querySelector(`.sp-lane[data-person="${d.who}"]`), pl = placedIn(cal)[d.key];
      if (!lane || !pl) return;
      const len = Math.max(0.5, half(workBetween(cal, d.who, pl.start, Math.max(pl.start + 0.5, dayAt(lane, e.clientX, cal) + 0.5))));
      if (len !== pl.days) { d.pending = len; pl.days = len; render(); }
      return;
    }
    clearOver();
    const tg = target(e.clientX, e.clientY); (tg.lane || tg.tray)?.classList.add("over");
    if (tg.lane) showShadow(e, d, cal);
  }
  function dragDrop(e, d) {
    clearOver();
    const cal = calendar(); if (!cal) return;
    if (d.resize) { resizing = false; if (d.pending != null) commit(x => { x.plans[cal.startIso].placed[d.key].days = d.pending; }, "Ticket resized", d.before); return; }
    const tg = target(e.clientX, e.clientY);
    if (tg.lane) {
      const lane = $("plGrid").querySelector(`.sp-lane[data-person="${d.who}"]`);
      const start = dayAt(lane, e.clientX - d.gx, cal), est = dropDays(d.key);
      commit(x => {
        x.plans[cal.startIso] = x.plans[cal.startIso] || { placed: {} };
        const p = x.plans[cal.startIso].placed;
        p[d.key] = { start, days: p[d.key]?.days ?? est, who: d.who };
        x.bucket = x.bucket.filter(k => k !== d.key);
      }, "Ticket planned");
    } else if (tg.tray && placedIn(cal)[d.key]) commit(x => {
      delete x.plans[cal.startIso].placed[d.key];
      if (!x.bucket.includes(d.key)) x.bucket.unshift(d.key);
    }, "Ticket back in bucket");
    else render();
  }

  // Consecutive sprint workdays with the same value become one range, e.g. "02.11 - 04.11, 06.11 (half day)".
  function dayRuns(cal, valueAt, suffix) {
    const runs = [];
    for (let i = 0; i < cal.n; i++) {
      const v = valueAt(i);
      if (!v) continue;
      const last = runs[runs.length - 1];
      if (last && last.to === i - 1 && last.v === v) last.to = i; else runs.push({ from: i, to: i, v });
    }
    return runs.map(r => (r.from === r.to ? ddmm(cal.days[r.from]) : `${ddmm(cal.days[r.from])} - ${ddmm(cal.days[r.to])}`) + suffix(r.v)).join(", ");
  }

  function slackMessage(cal) {
    const placed = placedIn(cal), site = `https://${App.config.jiraSite}/browse/`;
    const lines = [`**<!here> DEV Sprint Planning - \`${ddmm(cal.start)} - ${ddmm(cal.end)}\`**`];
    for (const pid of cfg().people) {
      const mine = Object.entries(placed).filter(([k]) => info.get(k)?.who === pid).sort((a, b) => a[1].start - b[1].start);
      const off = dayRuns(cal, i => offAt(cal, pid, i), v => v === 0.5 ? " (half day)" : "");
      const onCall = dayRuns(cal, i => Sprint.onCallOn(pid, cal.days[i]) ? 1 : 0, () => "");
      if (!mine.length && !off && !onCall) continue;
      lines.push(`- **${person(pid).short === "Me" ? person(pid).name.replace(" (me)", "") : person(pid).short}**`);
      for (const [k, pl] of mine) lines.push(`  - **\`${fmtDays(pl.days)}\`** - [${(info.get(k)?.summary || k).replace(/[\[\]]/g, "")}](${site}${k})`);
      if (off) lines.push(`  - Time off: ${off}`);
      if (onCall) lines.push(`  - On call: ${onCall}`);
    }
    return lines.join("\n");
  }

  function openFinalize() {
    const cal = calendar(); if (!cal) return;
    const placed = placedIn(cal), keys = Object.keys(placed);
    const blocked = keys.filter(k => blockReasons(k).length || !info.has(k));
    const box = $("plDlgBody"); box.textContent = "";
    if (blocked.length) {
      box.append(el("p", "pl-err", `These tickets can't be finalized until fixed in Jira: ${blocked.join(", ")}. Refresh after fixing them.`));
      $("plDlgOk").disabled = true;
    } else $("plDlgOk").disabled = false;
    const toAdd = keys.filter(k => !info.get(k)?.openSprints.includes(cal.sp.id));
    box.append(el("h5", null, `Jira: add ${toAdd.length} ticket${toAdd.length === 1 ? "" : "s"} to ${cal.sp.name}`));
    const ul = el("ul", "pl-list");
    for (const k of keys) ul.append(el("li", null, `${k} – ${info.get(k)?.summary || ""}${toAdd.includes(k) ? "" : " (already in this sprint)"}`));
    box.append(ul);
    box.append(el("p", "asof", "Jira moves tickets that are still open into the next sprint when it closes this one."));
    box.append(el("h5", null, "Current sprint page"));
    box.append(el("p", "asof", cal.current ? "Its timeline is replaced by this plan now. Sprint tickets not on this plan go to its Not scheduled bucket." : "Its timeline is replaced by this plan once the next sprint starts. Sprint tickets not on this plan go to its Not scheduled bucket."));
    const post = el("input"); post.type = "checkbox"; post.id = "plPostSlack"; post.checked = true;
    const lbl = el("label", "pl-post"); lbl.append(post, " Slack: post to #automations-dev");
    const pre = el("pre", "pl-pre", slackMessage(cal));
    const sync = () => { pre.classList.toggle("off", !post.checked); $("plDlgOk").textContent = post.checked ? "Finalize: update Jira and post" : "Finalize: update Jira only"; };
    post.onchange = sync; sync();
    const h = el("h5"); h.append(lbl); box.append(h, pre);
    $("plDlgStatus").textContent = "";
    $("plDlg").hidden = false;
  }

  async function finalize() {
    const cal = calendar(); if (!cal || busy) return;
    const postSlack = $("plPostSlack")?.checked !== false;
    busy = true; $("plDlgOk").disabled = true; $("plDlgCancel").disabled = true;
    const status = msg => { $("plDlgStatus").textContent = msg; };
    const server = App.config.connectors.jira, placed = structuredClone(placedIn(cal));
    const toAdd = Object.keys(placed).filter(k => !info.get(k)?.openSprints.includes(cal.sp.id));
    const changed = [];
    const setSprint = (key, sprintId) => App.mcp.callTool(server, "editJiraIssue", { cloudId: App.config.jiraSite, issueIdOrKey: key, fields: { customfield_10020: sprintId } }, { cache: false });
    async function rollbackJira() {
      const failed = [];
      for (const c of changed.reverse()) { try { await setSprint(c.key, c.prev); } catch (e) { failed.push(c.key); } }
      return failed;
    }
    let prevSprintDoc;
    try {
      for (const k of toAdd) {
        status(`Adding ${k} to ${cal.sp.name}…`);
        await setSprint(k, cal.sp.id);
        changed.push({ key: k, prev: info.get(k)?.openSprints[0] ?? null });
      }
      status("Saving the plan for Current sprint…");
      prevSprintDoc = await Sprint.setFinalized(cal.startIso, Object.fromEntries(Object.entries(placed).map(([k, p]) => [k, { start: p.start, days: p.days }])));
      if (postSlack) {
        status("Posting to #automations-dev…");
        await App.mcp.callTool(App.config.connectors.slack, "slack_send_message", { channel_id: cfg().planningChannel, message: slackMessage(cal) }, { cache: false });
      }
    } catch (e) {
      status("Something failed. Rolling back…");
      const failed = await rollbackJira();
      if (prevSprintDoc !== undefined) { try { await Sprint.restoreDoc(prevSprintDoc); } catch (err) {} }
      const why = errorText(e, e?.server || "A connector");
      const slackUnsure = prevSprintDoc !== undefined && (e?.code === "server_unavailable" || e?.code === "upstream_error");
      notice = { kind: "err", text: `Finalize didn't complete, so it was rolled back. ${why}` +
        (failed.length ? ` Could not restore the sprint on: ${failed.join(", ")}; please fix those in Jira.` : "") +
        (slackUnsure ? " Slack didn't confirm the message; check #automations-dev in case it was posted." : "") };
      busy = null; $("plDlg").hidden = true; $("plDlgCancel").disabled = false;
      clearUndo(); render(); loadTickets(); return;
    }
    busy = null; $("plDlg").hidden = true; $("plDlgCancel").disabled = false;
    notice = { kind: "info", text: `Plan finalized: ${toAdd.length} ticket${toAdd.length === 1 ? "" : "s"} added to ${cal.sp.name}, ${postSlack ? "posted to #automations-dev" : "nothing posted to Slack"}.` };
    // Current sprint lists tickets from the shared Jira load, which doesn't know about the ones just added yet.
    clearUndo(); render(); loadTickets(); loadJira();
  }

  // Keeps the Current sprint page as it is: its own placements become the "finalized" plan, so nothing there changes.
  let skipArmed = null;
  async function skip() {
    const cal = calendar(); if (!cal?.current || busy) return;
    if (!skipArmed) {
      $("plSkip").textContent = "Click again to skip";
      skipArmed = setTimeout(() => { skipArmed = null; render(); }, 4000);
      return;
    }
    clearTimeout(skipArmed); skipArmed = null;
    busy = true; render();
    try {
      const prev = await Sprint.setFinalized(cal.startIso, Sprint.placedNow());
      notice = { kind: "info", text: `Skipped ${cal.sp.name}. Nothing was changed in Jira or posted to Slack.` };
      setUndo("Sprint skipped", async () => { await Sprint.restoreDoc(prev); notice = null; render(); });
    } catch (e) {
      notice = { kind: "err", text: "Couldn't skip the sprint. " + errorText(e, "Storage") };
    }
    busy = null; render(); loadTickets();
  }

  function attach(col) {
    col.doc(DOC).onSnapshot(s => { loaded = true; if (resizing) return; doc = s.exists ? s.data() : null; render(); }, () => {});
  }

  function init() {
    $("plAdd").addEventListener("submit", e => { e.preventDefault(); const v = $("plKeys").value; $("plKeys").value = ""; addKeys(v); });
    $("plFinalize").onclick = openFinalize;
    $("plSkip").onclick = skip;
    $("plDlgCancel").onclick = () => { if (!busy) $("plDlg").hidden = true; };
    $("plDlgOk").onclick = finalize;
    $("plDlg").onkeydown = e => { if (e.key === "Escape" && !busy) $("plDlg").hidden = true; };
    if (App.userCol) attach(App.userCol); else App.storeReady.push(attach);
    App.refreshers.push({ run: loadTickets, last: () => jira.at, busy: () => jira.status === "loading", active: visible });
    App.listeners.push(() => {
      render();
      if (visible() && unresolved().length && jira.status !== "error") loadTickets();
      const cal = visible() && calendar();
      if (cal) Sprint.ensureOff(cal.all[cal.all.length - 1]);
    });
  }
  function onShow() {
    render();
    if (!jira.at || jira.status === "error" || unresolved().length) loadTickets();
    const cal = calendar();
    if (cal) Sprint.ensureOff(cal.all[cal.all.length - 1]);
  }

  return { init, onShow };
})();
