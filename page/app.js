"use strict";
/* Routing, the refresh loop, and start-up. Views: #queue and #pr-<number>. */
let current = null, pendingRedraw = false, redrawTimer = null;
function route() {
  const m = location.hash.replace(/^#/, "").match(/^pr-([A-Za-z0-9-]+)$/), slug = m && m[1];
  const hit = slug && App.open.concat(App.closed).find(r => slugOf(r.n) === slug), n = slug ? (hit ? hit.n : /^\d+$/.test(slug) ? Number(slug) : slug) : null, key = n ? "pr-" + slug : "queue";
  const keepScroll = current && current.key === key ? window.scrollY : 0;
  if (current && current.cleanup) current.cleanup();
  $("tip").hidden = true;
  const view = $("view"), host = $("vbarHost"), nav = $("secnav"); host.replaceChildren(); nav.replaceChildren();
  const q = el("a", null, "Queue"); q.href = "#queue"; nav.append(q);
  if (n) {
    const p = el("a", null, prLabel(n)); p.href = "#pr-" + slugOf(n); p.setAttribute("aria-current", "page"); nav.append(p);
    const out = renderPR(n); view.replaceChildren(out.node); if (out.bar) host.append(out.bar);
    current = { key, cleanup: out.cleanup, busy: out.busy };
  } else {
    q.setAttribute("aria-current", "page");
    view.replaceChildren(renderQueue()); current = { key, busy: () => !!ui.typing };
  }
  window.scrollTo(0, keepScroll);
}
/* Data arrives at any time. A view that is being typed in, or that has a dialog open, is left alone and redrawn afterwards. */
function redraw() {
  if (current && current.busy && current.busy()) { pendingRedraw = true; return; }
  pendingRedraw = false; route();
}
function schedule() { clearTimeout(redrawTimer); redrawTimer = setTimeout(redraw, 90); }
setInterval(() => { if (pendingRedraw) redraw(); }, 1500);
setInterval(() => { if (current && current.key === "queue") schedule(); }, 60000);
addEventListener("hashchange", () => { if (App.modalCtl && !App.modalCtl.locked) App.modalCtl.close(); current = current && { key: null, cleanup: current.cleanup }; route(); });

$("refresh").onclick = async () => {
  if (!App.mcp) { toast("Connectors are not available in this view."); return; }
  if (App.loading) return;
  await refresh(true);
  if (App.at && !App.errors.github) toast("Up to date as of " + hm(App.at));
};

async function boot() {
  App.listeners.push(schedule);
  try { const r = await fetch("config.json"); if (r.ok) { const c = await r.json(); Object.assign(App.cfg, c, { bots: (c.bots || []).map(b => String(b).toLowerCase()) }); } } catch (e) { /* defaults stay */ }
  loadCache(); route();
  if (!window.claude || !window.claude.use) { App.booted = true; route(); return; }
  const [db, mcp] = await Promise.all([window.claude.use("db"), window.claude.use("mcp")]);
  App.db = db; App.mcp = mcp; App.booted = true;
  await bootStore();
  loadCache(); route();
  refresh(false);
  const every = Math.max(2, Number(App.cfg.refreshMinutes) || 5) * 60000;
  /* Keeps checking while the tab is in the background, so a review is already started, or finished, when the reader comes back.
     Browsers slow background timers down, so coming back to the tab also refreshes when the data is more than a minute old. */
  setInterval(() => refresh(false), every);
  setInterval(quickCheck, 60000);   // one light call a minute for new review requests; see quickCheck
  document.addEventListener("visibilitychange", () => { if (!document.hidden && App.at && Date.now() - App.at > 60000) refresh(false); });
}
boot();
