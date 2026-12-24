"use strict";
/* Shared helpers, app state, the store (page database) and the browser cache. */
const $ = id => document.getElementById(id);
function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
function btn(cls, text, fn) { const b = el("button", cls, text); b.type = "button"; if (fn) b.onclick = fn; return b; }
function extLink(cls, text, href) {
  const a = el("a", cls, text);
  if (typeof href === "string" && href.startsWith("https://")) { a.href = href; a.target = "_blank"; a.rel = "noopener"; }
  return a;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hm = d => new Date(d).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
const cut = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
/* Strips HTML comments and tags from GitHub comment bodies before showing an excerpt. */
const plain = s => String(s || "").replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ").replace(/[`*_#>]/g, "").replace(/\s+/g, " ").trim();
function minsSince(iso) { const t = Date.parse(iso); return isNaN(t) ? null : Math.max(0, Math.round((Date.now() - t) / 60000)); }
function span(mins) {
  if (mins == null) return "";
  if (mins < 60) return mins + " min";
  const h = Math.floor(mins / 60);
  if (h < 24) return h + " h";
  const d = Math.floor(h / 24), r = h % 24;
  return d + " d" + (r && d < 7 ? " " + r + " h" : "");
}
const agoText = iso => { const m = minsSince(iso); return m == null ? "" : m < 2 ? "just now" : span(m) + " ago"; };

let toastTimer = null;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3200); }

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage is optional */ } },
};

const App = {
  cfg: { repo: "", me: "", jiraSite: "", triggerId: "", refreshMinutes: 5, bots: [], connectors: { github: "GitHub", jira: "atlassian", tasks: "Claude Code Remote", slack: "Slack" } },
  slack: { users: {} },   // GitHub login -> {id, name, email, confirmed} on Slack, from config/slack
  db: null, mcp: null, booted: false,
  store: { reviews: {}, runs: {}, decisions: {}, prs: {} }, storeErr: null,
  open: [], closed: [], src: {}, jira: {}, at: null, loading: false, loadedOnce: false,
  errors: {},           // source -> {code, message}
  listeners: [],
};
function emit(what) { for (const f of App.listeners) { try { f(what); } catch (e) { console.error(e); } } }
/* A PR in the desk's own repository is keyed by its number. A PR from another repository is keyed "owner~repo~number". */
const isExt = n => typeof n === "string" && n.indexOf("~") > 0;
const refOf = n => { if (isExt(n)) { const p = n.split("~"); return { owner: p[0], repo: p[1], num: Number(p[2]) }; } const m = App.cfg.repo.split("/"); return { owner: m[0], repo: m[1], num: Number(n) }; };
const repoArgs = n => { const r = refOf(n); return { owner: r.owner, repo: r.repo }; };
const prNum = n => refOf(n).num;
const prLabel = n => isExt(n) ? refOf(n).repo + " #" + refOf(n).num : "#" + n;
const prUrl = n => { const r = refOf(n); return "https://github.com/" + r.owner + "/" + r.repo + "/pull/" + r.num; };
const slugOf = n => String(n).replace(/[^A-Za-z0-9]+/g, "-");
const sameKey = (a, b) => String(a) === String(b);
const byNewest = (a, b) => (typeof b.n === "number" ? b.n : -1) - (typeof a.n === "number" ? a.n : -1) || String(a.n).localeCompare(String(b.n));
const isMe = login => !!login && login.toLowerCase() === App.cfg.me.toLowerCase();
const isBot = login => { const l = String(login || ""); return /\[bot\]$|-bot$/i.test(l) || App.cfg.bots.includes(l.replace(/\[bot\]$/i, "").toLowerCase()); };
const botName = login => String(login || "").replace(/\[bot\]$/i, "");
/* GitHub, or the connector in front of it, refusing because too many requests came in a short time. Such a request was not carried out. */
const isRateLimit = e => !!e && (e.code === "rate_limited" || /\b429\b|too many requests|rate limit/i.test(String(e.message || "")));
const errOf = e => ({ code: (e && e.code) || "upstream_error", message: String((e && e.message) || e || "").slice(0, 300), retryable: !!(e && e.retryable), server: e && e.server });

/* What to tell the reader for each connector failure. One line each, with the fix when there is one. */
function errorCopy(err, connector) {
  const c = connector || err.server || "the connector";
  switch (err.code) {
    case "needs_reauth": return "Reconnect " + c + " in claude.ai Settings → Connectors, then press Refresh.";
    case "server_not_connected": case "server_not_found": case "selection_required": return "Add " + c + " in claude.ai Settings → Connectors, then press Refresh.";
    case "not_in_manifest": case "not_granted": case "consent_required": return c + " is not allowed for this page. Allow it in the page's Permissions menu, then press Refresh.";
    case "approval_required": return c + " needs your approval for this action. Try again and approve when asked.";
    case "blocked_by_policy": return "Your organization blocks this " + c + " action from pages.";
    case "rate_limited": return c + " is rate limited right now. The page will try again on the next refresh.";
    case "server_unavailable": return c + " did not answer. Showing the last loaded data.";
    case "capability_disabled": case "capability_removed": return "Connectors are not available in this view. Open the page in claude.ai.";
    case "tool_error": return isRateLimit(err) ? c + " is rate limited right now. Showing the last loaded data." : c + " reported: " + cut(err.message, 160);
    default: return c + " failed: " + cut(err.message, 160);
  }
}

/* ---------- store ---------- */
async function bootStore() {
  const db = App.db; if (!db) return;
  try {
    const s = await Promise.race([db.doc("config/app").get(), new Promise((_, no) => setTimeout(() => no({ code: "unavailable", message: "The store did not answer in time." }), 10000))]);
    if (s.exists) Object.assign(App.cfg, s.data());
  } catch (e) { App.storeErr = errOf(e); }
  db.doc("config/slack").get().then(s => { if (s.exists) App.slack = { users: s.data().users || {} }; }).catch(() => {});
  for (const name of ["reviews", "runs", "decisions", "prs"]) {
    db.collection(name).onSnapshot(snap => {
      const m = {}; for (const d of snap.docs) m[d.id] = d.data();
      App.store[name] = m; emit("store:" + name);
    }, err => { App.storeErr = errOf(err); emit("store"); });
  }
}
/* One write at a time per document; the latest data wins. */
const writeQ = {};
function saveDoc(path, data) {
  if (!App.db) return Promise.reject({ code: "not_granted", message: "The page database is not available in this view." });
  const q = writeQ[path] || (writeQ[path] = { busy: false, next: null, promise: null });
  q.next = data;
  if (q.busy) return q.promise;
  q.busy = true;
  q.promise = (async () => { try { while (q.next) { const d = q.next; q.next = null; await App.db.doc(path).set(d); } } finally { q.busy = false; } })();
  return q.promise;
}
const soonTimers = {};
function saveSoon(path, getData, ms) {
  clearTimeout(soonTimers[path]);
  soonTimers[path] = setTimeout(() => { saveDoc(path, getData()).catch(e => toast("Couldn't save your changes: " + errOf(e).message)); }, ms || 700);
}
function patchPrState(n, patch) {
  const cur = Object.assign({}, App.store.prs[n] || {}, patch);
  App.store.prs[n] = cur;
  return saveDoc("prs/" + n, cur);
}

/* ---------- modal + tooltip ---------- */
function openModal(label, build) {
  const m = $("modal"); m.replaceChildren();
  const dlg = el("div", "dlg"); dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-label", label);
  const ctl = { locked: false, close() { m.hidden = true; m.replaceChildren(); document.removeEventListener("keydown", onKey); } };
  const onKey = e => { if (e.key === "Escape" && !ctl.locked) ctl.close(); };
  const origClose = ctl.close; ctl.close = () => { origClose(); if (App.modalCtl === ctl) App.modalCtl = null; };
  App.modalCtl = ctl;
  build(dlg, ctl); m.append(dlg); m.hidden = false;
  m.onclick = e => { if (e.target === m && !ctl.locked) ctl.close(); };
  document.addEventListener("keydown", onKey);
  return ctl;
}
/* Custom tooltip: native titles are unreliable inside the artifact frame. Shows on hover and on tap. */
(function () {
  const tip = $("tip"); let timer = null;
  function show(t) { tip.textContent = t.dataset.tip; tip.hidden = false; const r = t.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight; let x = r.left + r.width / 2 - w / 2; x = Math.max(8, Math.min(x, innerWidth - w - 8)); let y = r.top - h - 6; if (y < 8) y = r.bottom + 6; tip.style.left = x + "px"; tip.style.top = y + "px"; }
  document.addEventListener("pointerover", e => { const t = e.target.closest && e.target.closest("[data-tip]"); if (t && e.pointerType !== "touch") show(t); });
  document.addEventListener("pointerout", e => { if (e.target.closest && e.target.closest("[data-tip]")) tip.hidden = true; });
  document.addEventListener("click", e => { const t = e.target.closest && e.target.closest("[data-tip]"); if (!t) { tip.hidden = true; return; } show(t); clearTimeout(timer); timer = setTimeout(() => { tip.hidden = true; }, 3500); });
  addEventListener("scroll", () => { tip.hidden = true; }, { passive: true });
})();
