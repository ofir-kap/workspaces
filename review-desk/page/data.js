"use strict";
/* Live data: GitHub searches and per-PR reads, Jira tickets, and what is derived from them.
   Nothing here is stored except a browser cache used for the first paint. */
const CACHE_KEY = "rd-cache-v1", JIRA_CACHE = "rd-jira-v1";
const AUTHZ = ["needs_reauth", "server_not_connected", "server_not_found", "selection_required", "not_in_manifest", "blocked_by_policy", "not_granted", "consent_required", "capability_disabled", "capability_removed"];
const call = async (server, tool, input) => (await App.mcp.callTool(server, tool, input, { cache: false })).payload;
/* When a request is refused for coming too fast, the page's own background reads stop for a minute, and they also stop
   while a review is being posted: what the reader is doing must not be refused because of reads nobody is waiting for. */
App.posting = 0; App.quietUntil = 0;
const gh = async (tool, input) => { try { return await call(App.cfg.connectors.github, tool, input); } catch (e) { if (isRateLimit(e)) App.quietUntil = Date.now() + 60000; throw e; } };
const ghQuiet = () => App.posting > 0 || App.quietUntil > Date.now();
const prRead = (method, n, extra) => gh("pull_request_read", Object.assign({ method, pullNumber: prNum(n) }, repoArgs(n), extra || {}));
const asList = (p, key) => Array.isArray(p) ? p : (p && Array.isArray(p[key]) ? p[key] : []);
const loginOf = u => typeof u === "string" ? u : (u && u.login) || "";
const labelNames = ls => (ls || []).map(l => typeof l === "string" ? l : (l && l.name) || "").filter(Boolean);
const commentId = c => { const m = /discussion_r(\d+)/.exec((c && c.html_url) || ""); return m ? Number(m[1]) : (c && c.id) || null; };
const jiraKeyOf = title => { const m = /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(title || ""); return m ? m[1] : null; };
const typeOf = title => { const m = /^([a-z]+)[(:!]/.exec(title || ""); return m ? m[1] : null; };

function slim(item) {
  return { n: item.number, title: item.title, url: item.html_url, author: loginOf(item.user), labels: labelNames(item.labels), draft: !!item.draft,
    updated_at: item.updated_at, created_at: item.created_at, state: item.state, merged_at: (item.pull_request && item.pull_request.merged_at) || null, closed_at: item.closed_at || null };
}
async function search(q) {
  const p = await gh("search_pull_requests", { query: q + " repo:" + App.cfg.repo, perPage: 50, sort: "updated", order: "desc" });
  return asList(p, "items").map(slim);
}

/* Latest decisive review per person: an approval or a change request stands until replaced; a plain comment does not cancel it. */
function effective(list) {
  const decisive = list.filter(r => r.state === "APPROVED" || r.state === "CHANGES_REQUESTED");
  const last = list[list.length - 1], pick = decisive.length ? decisive[decisive.length - 1] : last;
  return pick ? { state: pick.state, at: last.submitted_at, commit: last.commit_id, decided_at: pick.submitted_at } : null;
}

async function loadDetail(item, wantComments) {
  const n = item.n;
  const pr = await prRead("get", n);
  const reviews = asList(await prRead("get_reviews", n, { perPage: 100 }), "reviews");
  let threads = [], after = null;
  for (let i = 0; i < 4; i++) {
    const p = await prRead("get_review_comments", n, Object.assign({ perPage: 50 }, after ? { after } : {}));
    threads = threads.concat(asList(p, "review_threads"));
    if (!(p && p.pageInfo && p.pageInfo.hasNextPage && p.pageInfo.endCursor)) break;
    after = p.pageInfo.endCursor;
  }
  const checks = asList(await prRead("get_check_runs", n, { perPage: 100 }), "check_runs");
  const comments = wantComments ? asList(await prRead("get_comments", n, { perPage: 100 }), "comments") : [];

  const byUser = {};
  for (const r of reviews) { const who = loginOf(r.user); if (!who || r.state === "PENDING" || r.state === "DISMISSED") continue; (byUser[who] = byUser[who] || []).push(r); }
  for (const who in byUser) byUser[who].sort((a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)));
  const meKey = Object.keys(byUser).find(isMe), mine = meKey ? effective(byUser[meKey]) : null;
  const hasPending = reviews.some(r => isMe(loginOf(r.user)) && r.state === "PENDING");
  const requestedList = (pr.requested_reviewers || []).map(loginOf);
  const humans = [], bots = [];
  const mark = s => s === "APPROVED" ? "ok" : s === "CHANGES_REQUESTED" ? "no" : "cm";
  for (const who in byUser) { if (who === loginOf(pr.user)) continue; (isBot(who) ? bots : humans).push([botName(who), mark(effective(byUser[who]).state)]); }
  for (const who of requestedList) if (!byUser[who]) (isBot(who) ? bots : humans).push([botName(who), "wait"]);

  let myLastAt = mine ? mine.at : "";
  for (const t of threads) for (const c of t.comments || []) if (isMe(c.author) && c.created_at > myLastAt) myLastAt = c.created_at;
  for (const c of comments) if (isMe(loginOf(c.user)) && c.created_at > myLastAt) myLastAt = c.created_at;

  /* Some bots post under a person's account and mark their comments; and a quoted line that names you is not a mention. */
  const botWritten = body => /^\s*<!--\s*[\w-]*bot[\w-]*/i.test(body || "") || /\*\*[\w-]*bot \(AI/i.test(body || "");
  const unquoted = body => String(body || "").split("\n").filter(l => !/^\s*>/.test(l)).join("\n");
  const replies = [];
  for (const t of threads) {
    const cs = t.comments || []; if (!cs.length || t.is_resolved) continue;
    const myLast = cs.filter(c => isMe(c.author)).pop(), last = cs[cs.length - 1];
    if (!myLast || isMe(last.author) || isBot(last.author) || botWritten(last.body) || !(last.created_at > myLast.created_at)) continue;
    replies.push({ id: "r" + commentId(last), kind: "thread", threadId: t.id, rootId: commentId(cs[0]), commentId: commentId(last), path: last.path, line: last.line || last.original_line || null,
      from: last.author, at: last.created_at, url: last.html_url, excerpt: cut(plain(last.body), 400),
      thread: cs.slice(-4).map(c => ({ by: c.author, at: c.created_at, text: cut(plain(c.body), 700) })) });
  }
  const tag = new RegExp("@" + App.cfg.me.replace(/[^\w-]/g, "") + "(?![\\w-])", "i");
  for (const c of comments) {
    const who = loginOf(c.user);
    if (isMe(who) || isBot(who) || botWritten(c.body) || !tag.test(unquoted(c.body)) || (myLastAt && !(c.created_at > myLastAt))) continue;
    replies.push({ id: "r" + c.id, kind: "conversation", commentId: c.id, from: who, at: c.created_at, url: c.html_url, excerpt: cut(plain(c.body), 400),
      thread: [{ by: who, at: c.created_at, text: cut(plain(c.body), 700) }] });
  }

  let ci = checks.length ? "pass" : "none";
  if (checks.some(r => ["failure", "timed_out", "action_required", "startup_failure"].includes(r.conclusion))) ci = "fail";
  else if (checks.some(r => r.status !== "completed")) ci = "running";

  let newCommits = 0;
  if (mine && mine.commit && mine.commit !== pr.head.sha) {
    newCommits = -1;
    try { const cs = asList(await prRead("get_commits", n, { perPage: 100 }), "commits"), i = cs.findIndex(c => c.sha === mine.commit); if (i >= 0) newCommits = cs.length - 1 - i; } catch (e) { /* count stays unknown */ }
  }
  return { n, title: pr.title, url: pr.html_url, author: loginOf(pr.user), labels: labelNames(pr.labels), draft: !!pr.draft, state: pr.state, merged: !!pr.merged,
    head: pr.head.ref, sha: pr.head.sha, base: pr.base.ref, add: pr.additions, del: pr.deletions, files: pr.changed_files,
    updated_at: item.updated_at || pr.updated_at, created_at: pr.created_at, requested: requestedList.some(isMe), humans, bots, mine, hasPending, newCommits, replies, ci,
    openThreads: threads.filter(t => !t.is_resolved).length, hadComments: !!wantComments };
}
function partial(item, prev, err, requested) {
  if (prev) return Object.assign({}, prev, { err });
  return { n: item.n, title: item.title, url: item.url, author: item.author, labels: item.labels, draft: item.draft, state: "open", merged: false, head: "", sha: "", base: "",
    add: null, del: null, files: null, updated_at: item.updated_at, created_at: item.created_at, requested, humans: [], bots: [], mine: null, hasPending: false, newCommits: 0, replies: [], ci: "none", openThreads: 0, err, partial: true };
}

/* Runs tasks a few at a time with a small gap, so a refresh never fires a burst. */
async function pool(tasks, size) {
  let i = 0;
  const worker = async () => { while (i < tasks.length) { const t = tasks[i++]; await t(); await sleep(120); } };
  await Promise.all(Array.from({ length: Math.min(size, tasks.length) }, worker));
}

function saveCache() { LS.set(CACHE_KEY, { at: App.at, open: App.open, closed: App.closed, src: App.src, me: App.cfg.me, repo: App.cfg.repo }); }
function loadCache() {
  const c = LS.get(CACHE_KEY, null);
  if (c && c.me === App.cfg.me && c.repo === App.cfg.repo && Array.isArray(c.open)) { App.open = c.open; App.closed = c.closed || []; App.src = c.src || {}; App.at = c.at || null; }
  App.jira = LS.get(JIRA_CACHE, {});
}

/* The repository's live list of open PRs, cut down to the ones that ask for this reviewer. One call, and no search index in between. */
async function liveRequested() {
  const rp = App.cfg.repo.split("/");
  const live = asList(await gh("list_pull_requests", { owner: rp[0], repo: rp[1], state: "open", sort: "updated", direction: "desc", perPage: 50, fields: ["number", "title", "draft", "html_url", "user", "requested_reviewers", "created_at", "updated_at"] }), "items");
  return live.filter(it => it && (it.requested_reviewers || []).map(loginOf).some(isMe));
}
/* Between full refreshes, one cheap call a minute looks for a review request that is not on the board yet.
   Finding one runs a full refresh straight away, which adds the card and starts its review.
   The same PR does not set off a second refresh for ten minutes, so a PR that cannot be loaded never causes a loop. */
let quickBusy = false; const quickSeen = {};
async function quickCheck() {
  if (quickBusy || App.loading || !App.mcp || !App.cfg.repo || !App.loadedOnce || App.errors.github || ghQuiet()) return;
  quickBusy = true;
  try {
    const waiting = new Set(App.open.filter(r => r.requested).map(r => String(r.n))), now = Date.now();
    const fresh = (await liveRequested()).filter(it => !waiting.has(String(it.number)) && !(quickSeen[it.number] && now - quickSeen[it.number] < 600000));
    App.liveErr = null;
    if (fresh.length) { for (const it of fresh) quickSeen[it.number] = now; await refresh(false); }
  } catch (e) { App.liveErr = errOf(e); }
  finally { quickBusy = false; }
}

async function refresh(force) {
  if (!App.mcp || App.loading || !App.cfg.repo || App.posting > 0 || (!force && ghQuiet())) return;
  App.loading = true; document.body.classList.add("refreshing"); emit("loading");
  try {
    const me = App.cfg.me, since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
    const Q = {
      req: "is:open review-requested:" + me,
      rev: "is:open reviewed-by:" + me + " -author:" + me,
      men: "is:open mentions:" + me + " -author:" + me,
      mw: "is:merged review-requested:" + me + " -reviewed-by:" + me + " -author:" + me + " merged:>=" + since,
      done: "is:closed reviewed-by:" + me + " -author:" + me + " closed:>=" + since,
    };
    const found = {}; let denied = null;
    for (const k of Object.keys(Q)) {
      try { found[k] = await search(Q[k]); delete App.errors["gh:" + k]; }
      catch (e) { const err = errOf(e); App.errors["gh:" + k] = err; found[k] = App.src[k] || []; if (AUTHZ.includes(err.code)) { denied = err; break; } }
      await sleep(200);
    }
    /* GitHub's search can trail a new review request by several minutes. The repository's own list of open PRs is live,
       so a request found there is added to the search results. It is an extra source: if it fails, the search still stands. */
    if (!denied) {
      try {
        const have = new Set(found.req.map(x => x.n));
        const extra = (await liveRequested()).filter(it => !have.has(it.number)).map(it => slim(Object.assign({ state: "open" }, it)));
        if (extra.length) found.req = found.req.concat(extra);
        App.liveErr = null;
      } catch (e) { App.liveErr = errOf(e); }
    }
    if (denied) { App.open = []; App.closed = []; App.src = {}; App.errors = { github: denied }; LS.set(CACHE_KEY, null); return; }
    delete App.errors.github;
    const items = new Map(), inSet = k => new Set(found[k].map(x => x.n));
    for (const k of ["req", "rev", "men"]) for (const it of found[k]) if (!items.has(it.n)) items.set(it.n, it);
    for (const n of addedList()) if (!items.has(n)) items.set(n, Object.assign({ n, updated_at: null }, addedBasics(n)));
    const reqSet = inSet("req"), menSet = inSet("men"), prev = new Map(App.open.map(r => [r.n, r])), out = [];
    const tasks = [...items.values()].map(it => async () => {
      const p = prev.get(it.n), wantComments = menSet.has(it.n);
      const fresh = p && !p.err && !p.partial && !p.optimistic && p.updated_at === it.updated_at && p.ci !== "running" && !!p.hadComments === wantComments;
      if (fresh && !force) { out.push(p); return; }
      /* Once a read in this refresh was refused for coming too fast, the rest keep what is already known. */
      if (p && App.quietUntil > Date.now()) { out.push(p); return; }
      /* One failed read is retried once after a pause, when the connector says a retry may work. Writes are never retried. */
      try { out.push(await loadDetail(it, wantComments)); }
      catch (e) {
        let err = errOf(e), rec = null;
        if (!isRateLimit(err) && (err.retryable || err.code === "server_unavailable")) {
          await sleep(1500 + Math.random() * 1500);
          try { rec = await loadDetail(it, wantComments); } catch (e2) { err = errOf(e2); }
        }
        out.push(rec || partial(it, p, err, reqSet.has(it.n)));
      }
    });
    await pool(tasks, 2);
    /* Keep the basics of hand-added PRs in the store, so their card still reads properly when a later load fails. */
    for (const r of out) {
      if (!isAdded(r.n) || r.partial || r.err) continue;
      const s = App.store.prs[r.n] || {};
      if (s.title !== r.title || s.author !== r.author || s.url !== r.url || !!s.draft !== !!r.draft) patchPrState(r.n, { title: r.title, author: r.author, url: r.url, draft: !!r.draft }).catch(() => {});
    }
    App.open = out.map(settle).sort(byNewest);
    const doneSet = new Set();
    App.closed = [];
    for (const it of found.mw) { doneSet.add(it.n); App.closed.push(Object.assign({ kind: "mw" }, it)); }
    for (const it of found.done) if (!doneSet.has(it.n)) App.closed.push(Object.assign({ kind: "done" }, it));
    App.src = found; App.at = Date.now(); App.loadedOnce = true;
    saveCache();
    loadJira();
  } finally {
    App.loading = false; App.loadedOnce = true; document.body.classList.remove("refreshing"); emit("data");
    clearTimeout(diagTimer); diagTimer = setTimeout(writeDiag, 8000);
    setTimeout(autoStart, 3000);
  }
}
/* A small record of the last refresh, so a problem on live data can be diagnosed without a screenshot. */
let diagTimer = null;
function writeDiag() {
  if (!App.db) return;
  const brief = e => e ? { code: e.code || null, message: String(e.message || "").slice(0, 200) } : null;
  const flat = r => { const o = {}; for (const [k, v] of Object.entries(r)) { if (v === null || typeof v === "number" || typeof v === "boolean") o[k] = v; else if (typeof v === "string") o[k] = v.slice(0, 80); else if (Array.isArray(v)) o[k + "#"] = v.length; else if (k === "err") o[k] = brief(v); } return o; };
  const errors = {}; for (const [k, v] of Object.entries(App.errors || {})) errors[k] = brief(v);
  if (App.liveErr) errors["gh:live"] = brief(App.liveErr);
  const counts = {}; for (const [k, v] of Object.entries(App.src || {})) counts[k] = (v || []).length;
  saveDoc("diag/last", { at: new Date().toISOString(), counts, open: (App.open || []).slice(0, 30).map(flat), closed: (App.closed || []).length, errors, storeErr: brief(App.storeErr) }).catch(() => {});
}
async function refreshOne(n) {
  const at = () => App.open.findIndex(r => sameKey(r.n, n));
  const cur = App.open[at()]; if (!cur || !App.mcp) return;
  let rec = null, failed = null;
  try { rec = settle(await loadDetail({ n: cur.n, updated_at: null }, !!cur.hadComments)); } catch (e) { failed = errOf(e); }
  /* The list may have been replaced by a full refresh while this one PR was being read, so it is looked up again. */
  const i = at(); if (i < 0) return;
  App.open[i] = rec || Object.assign({}, App.open[i], { err: failed });
  if (rec) saveCache();
  emit("data");
}

/* ---------- showing a posted review before GitHub confirms it ---------- */
/* When a review is posted from this page, its card moves at once to where GitHub is expected to put it, and GitHub is then
   read again. GitHub can trail by a few seconds, and a refresh that began before the post still carries the old state, so
   for two minutes anything read that does not show the new review yet is treated as old: the expected state (or GitHub's
   own newer answer, once there is one) stays on top of it. As soon as GitHub shows the review, GitHub decides where the
   card is; if that is not where it was put, a short note says where it went. */
const EXPECT_MS = 120000;
App.expect = {};
function expectedRec(rec, x) {
  const decisive = s => s === "APPROVED" || s === "CHANGES_REQUESTED";
  const now = x.event === "APPROVE" ? "APPROVED" : x.event === "REQUEST_CHANGES" ? "CHANGES_REQUESTED" : "COMMENTED";
  const stands = !decisive(now) && x.was && decisive(x.was.state) ? x.was : null;   // a plain comment leaves an earlier approval or change request standing
  const mine = { state: stands ? stands.state : now, at: x.at, commit: x.sha, decided_at: stands ? stands.decided_at : x.at };
  const me = botName(App.cfg.me), mark = mine.state === "APPROVED" ? "ok" : mine.state === "CHANGES_REQUESTED" ? "no" : "cm";
  const humans = (rec.humans || []).filter(h => String(h[0]).toLowerCase() !== String(me).toLowerCase()).concat([[me, mark]]);
  return Object.assign({}, rec, { mine, humans, requested: false, hasPending: false, newCommits: rec.sha && x.sha && rec.sha !== x.sha ? -1 : 0, optimistic: true });
}
const placeOf = v => { const c = COLS.find(c => c[0] === v.group); return c ? c[1] + (v.reason ? " (" + v.reason + ")" : "") : null; };
/* Every record on its way into the list passes through here. */
function settle(rec) {
  const k = rec && String(rec.n), x = k && App.expect[k];
  if (!x || rec.err || rec.partial) return rec;
  const expired = Date.now() - x.t > EXPECT_MS;
  if (expired) delete App.expect[k];
  /* rec.optimistic marks the expected state itself, carried over from the list rather than read from GitHub. */
  const shows = !rec.optimistic && (rec.state !== "open" || !!(rec.mine && rec.mine.at !== (x.was && x.was.at)));
  if (shows) {
    if (!x.confirmed) {
      const v = view(rec);
      if (v.group !== x.group) toast(prLabel(rec.n) + (placeOf(v) ? " is under " + placeOf(v) + "." : " is no longer open."));
    }
    x.confirmed = rec;
    return rec;
  }
  if (x.confirmed) return expired && !rec.optimistic ? rec : x.confirmed;
  if (rec.optimistic) return rec;
  if (!expired) return expectedRec(rec, x);
  toast(prLabel(rec.n) + ": GitHub does not show your review yet, so the card is where GitHub puts it.");
  return rec;
}
function expectReview(n, event, at) {
  const i = App.open.findIndex(r => sameKey(r.n, n)); if (i < 0) return;
  const cur = App.open[i], before = App.expect[String(cur.n)];
  const x = App.expect[String(cur.n)] = { event, at, t: Date.now(), sha: cur.sha, was: (cur.optimistic ? before && before.was : cur.mine) || null, group: null, confirmed: null };
  App.open[i] = expectedRec(cur, x); x.group = view(App.open[i]).group;
  saveCache(); emit("data");
  verifyExpected(cur.n);
}
/* Asks GitHub whether it shows the review yet, with one small read each time. The PR is read in full only once it does,
   and one last time after the two minutes, when GitHub decides either way. */
async function verifyExpected(n) {
  const k = String(n), x = App.expect[k];
  for (const wait of [2000, 4000, 8000, 20000, 45000, 50000]) {
    await sleep(wait);
    if (App.expect[k] !== x || x.confirmed) return;
    if (ghQuiet()) continue;
    let shows = Date.now() - x.t > EXPECT_MS;
    if (!shows) {
      try {
        const last = asList(await prRead("get_reviews", n, { perPage: 100 }), "reviews").filter(r => isMe(loginOf(r.user)) && r.state !== "PENDING" && r.state !== "DISMISSED").map(r => String(r.submitted_at)).sort().pop();
        shows = !!last && last !== (x.was && x.was.at);
      } catch (e) { continue; }
    }
    if (shows) await refreshOne(n);
  }
}

/* ---------- Jira: the area tag and the ticket link ---------- */
let jiraBusy = false;
async function loadJira() {
  if (jiraBusy || !App.mcp || !App.cfg.jiraSite) return;
  jiraBusy = true;
  try {
    const keys = [...new Set(App.open.concat(App.closed).map(r => jiraKeyOf(r.title)).filter(Boolean))];
    for (const key of keys) {
      const c = App.jira[key], age = c ? Date.now() - c.at : Infinity;
      if (c && (c.error ? age < 10 * 60000 : age < 24 * 3600000)) continue;
      try {
        const p = await call(App.cfg.connectors.jira, "getJiraIssue", { cloudId: App.cfg.jiraSite, issueIdOrKey: key, view: "evidence" });
        const d = (p && p.data) || p || {}, f = d.fields || {}, cf = f.customFields || {};
        const one = v => Array.isArray(v) ? (v[0] && (v[0].value || v[0].name)) || null : v && typeof v === "object" ? v.value || v.name || null : typeof v === "string" ? v : null;
        const product = one(cf.Product && cf.Product.value), squad = one(cf.Squad && cf.Squad.value);
        App.jira[key] = { at: Date.now(), area: product || squad || null, kind: product ? "product" : squad ? "squad" : null, epic: (f.parent && f.parent.fields && f.parent.fields.summary) || null, summary: f.summary || null };
        delete App.errors.jira;
      } catch (e) {
        const err = errOf(e); App.jira[key] = { at: Date.now(), error: err.code };
        App.errors.jira = err;
        if (AUTHZ.includes(err.code) || err.code === "approval_required") break;
      }
      LS.set(JIRA_CACHE, App.jira); emit("jira");
      await sleep(150);
    }
  } finally { jiraBusy = false; emit("jira"); }
}

/* ---------- derived views ---------- */
function stackInfo(list) {
  const rk = r => { const f = refOf(r.n); return f.owner + "/" + f.repo + ":"; };
  const byHead = {}; for (const r of list) if (r.head) byHead[rk(r) + r.head] = r;
  const info = {}, count = {};
  for (const r of list) {
    let root = r, depth = 1, guard = 0;
    while (root.base && byHead[rk(root) + root.base] && byHead[rk(root) + root.base] !== root && guard++ < 12) { root = byHead[rk(root) + root.base]; depth++; }
    info[r.n] = { id: root.n, i: depth }; count[root.n] = (count[root.n] || 0) + 1;
  }
  for (const n in info) { if (count[info[n].id] > 1) info[n].of = count[info[n].id]; else delete info[n]; }
  return info;
}
/* The reviewer task can only read the repositories attached to it; config/app.reviewRepos lists them. */
function repoReviewable(n) {
  const f = refOf(n), name = (f.owner + "/" + f.repo).toLowerCase();
  return (App.cfg.reviewRepos || [App.cfg.repo]).some(r => String(r).toLowerCase() === name);
}
function reviewState(rec) {
  const rv = App.store.reviews[rec.n], run = App.store.runs[rec.n], st = App.store.prs[rec.n] || {};
  if (!rv && !repoReviewable(rec.n)) return { state: "unsupported" };
  const started = st.last_started && st.last_started.at, startMin = minsSince(started), runMin = run ? minsSince(run.started_at) : null;
  const newerThan = t => rv && rv.finished_at && t && rv.finished_at > t;
  if (run && run.status === "running" && runMin != null && runMin < 20) return { state: "running", at: run.started_at };
  if (startMin != null && startMin < 4 && !newerThan(started)) return { state: "starting", at: started };
  if (rv && rv.head_sha && rec.sha && rv.head_sha === rec.sha) return { state: "ready", rv };
  if (run && run.status === "failed" && !newerThan(run.started_at)) return { state: "failed", note: run.error || "The run stopped before finishing." };
  if (rv && rec.sha) return { state: "stale", rv };
  if (rv) return { state: "ready", rv };
  if (run && run.status === "running") return { state: "failed", note: "The run started " + agoText(run.started_at) + " and never finished." };
  return { state: "none" };
}
/* What the prepared review suggests doing. Older stored reviews carry no recommendation, so it is derived from their findings. */
/* "No blocking findings" is what a review can honestly say when it found nothing that holds the PR: it read the code, it did not run it.
   Reviews stored before skill version 11 said "approve" for the same thing. */
const SUGGEST = { no_blocking_findings: ["No blocking findings", "muted"], approve: ["No blocking findings", "muted"], ask: ["Ask questions", "purple"], request_changes: ["Request changes", "bug"] };
function suggestionOf(rv) {
  if (!rv) return null;
  const r = rv.recommendation;
  if (r && SUGGEST[r.verdict]) return { verdict: r.verdict, label: SUGGEST[r.verdict][0], tone: SUGGEST[r.verdict][1], reason: r.reason || "" };
  const live = (rv.findings || []).filter(f => f.status !== "withdrawn" && !f.duplicate_of), has = s => live.some(f => f.severity === s);
  const verdict = has("blocker") ? "request_changes" : has("question") || has("should-fix") ? "ask" : "no_blocking_findings";
  return { verdict, label: SUGGEST[verdict][0], tone: SUGGEST[verdict][1], reason: "" };
}
function activeFindings(rv) { return (rv.findings || []).filter(f => f.status !== "withdrawn"); }
function reviewTone(rv) {
  const fs = activeFindings(rv).filter(f => f.default !== "drop");
  return fs.some(f => f.severity === "blocker") ? "bug" : fs.some(f => f.severity === "should-fix" || f.severity === "question") ? "check" : "ok";
}
function view(rec, stack) {
  const rv = App.store.reviews[rec.n], dec = App.store.decisions[rec.n] || {};
  const sent = id => !!(dec.replies && dec.replies[id] && (dec.replies[id].posted_at || dec.replies[id].dismissed_at));
  const replies = (rec.replies || []).filter(r => !sent(r.id));
  const v = { rec, stack: stack || null, replies, group: null, reason: null, since: null, sinceSource: "" };
  if (rec.requested) { v.group = "you"; v.reason = rec.mine ? "Re-requested" : "New"; v.since = (rv && rv.requested_from_me_at) || rec.updated_at; v.sinceSource = rv && rv.requested_from_me_at ? "Since the review was requested" : "Since the PR last changed (the request time is known once a review is prepared)"; }
  else if (replies.length) { v.group = "you"; v.reason = "Reply needed"; v.since = replies.map(r => r.at).sort()[0]; v.sinceSource = "Since they wrote"; }
  else if (rec.mine && rec.newCommits) { v.group = "you"; v.reason = rec.mine.state === "APPROVED" ? "Changed after approval" : "Changed since your review"; v.since = rec.updated_at; v.sinceSource = "Since the PR last changed"; }
  else if (rec.mine) { v.group = rec.mine.state === "APPROVED" ? "approved" : "author"; v.since = rec.mine.decided_at || rec.mine.at; v.sinceSource = "Since your review"; }
  if (!v.group && isAdded(rec.n) && rec.state === "open") { v.group = "you"; v.reason = "Added by you"; v.since = (App.store.prs[rec.n] || {}).added_at || rec.updated_at; v.sinceSource = "Since you added it"; }
  if (rec.state && rec.state !== "open") v.group = null;
  v.waitMin = minsSince(v.since);
  return v;
}
function boardData() {
  const stacks = stackInfo(App.open), views = App.open.map(r => view(r, stacks[r.n])).filter(v => v.group);
  const acked = n => !!(App.store.prs[n] && App.store.prs[n].acked);
  const mw = App.closed.filter(c => c.kind === "mw" && !acked(c.n)), done = App.closed.filter(c => c.kind !== "mw" || acked(c.n));
  return { views, mw, done };
}
const findOpen = n => App.open.find(r => sameKey(r.n, n)) || null;

/* ---------- PRs added by hand ---------- */
const isAdded = n => { const s = App.store.prs[n]; return !!(s && s.added && !s.removed); };
const addedBasics = n => { const s = App.store.prs[n] || {}; return { title: s.title || prLabel(n), author: s.author || "", url: s.url || prUrl(n), draft: !!s.draft, labels: [] }; };
const addedList = () => Object.keys(App.store.prs || {}).filter(isAdded).map(k => /^\d+$/.test(k) ? Number(k) : k).filter(n => isExt(n) || n > 0);
/* Accepts "23456" or "#23456" for the desk's own repository, or a GitHub pull-request link for any repository. */
function parsePrRef(text) {
  const t = String(text || "").trim(), m = t.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)/i);
  if (m) return (m[1] + "/" + m[2]).toLowerCase() === String(App.cfg.repo).toLowerCase() ? { n: Number(m[3]) } : { n: m[1] + "~" + m[2] + "~" + Number(m[3]) };
  const d = t.match(/^#?(\d{1,7})$/);
  return d ? { n: Number(d[1]) } : { error: "Enter a PR number, or a GitHub pull-request link for a PR in another repository." };
}
async function addPr(text) {
  const ref = parsePrRef(text); if (ref.error) throw { code: "input", message: ref.error };
  const n = ref.n;
  if (!App.mcp) throw { code: "not_granted", message: "Connectors are not available in this view." };
  if (App.open.some(r => sameKey(r.n, n)) && view(findOpen(n)).group) return { n, already: true };
  const rec = await loadDetail({ n, updated_at: null }, false);
  if (rec.state && rec.state !== "open") throw { code: "input", message: prLabel(n) + " is already " + (rec.merged ? "merged" : "closed") + "." };
  if (isMe(rec.author)) throw { code: "input", message: prLabel(n) + " is your own PR." };
  await patchPrState(n, { added: true, added_at: new Date().toISOString(), removed: null, title: rec.title, author: rec.author, url: rec.url, draft: !!rec.draft });
  const i = App.open.findIndex(r => sameKey(r.n, n)); if (i >= 0) App.open[i] = rec; else App.open.push(rec);
  App.open.sort(byNewest); saveCache(); emit("data");
  setTimeout(autoStart, 500);
  return { n };
}
async function removeAdded(n) { await patchPrState(n, { removed: new Date().toISOString() }); emit("store:prs"); }

/* ---------- the session behind a review ----------
   Every review is prepared in its own Claude session. The page links to it, so questions about a review
   are a normal chat with the session that wrote it. The run records its session; for a run this page
   started, the id is also known from the moment it starts. */
function sessionId(s) { s = String(s || "").replace(/^cse_/, "session_"); return /^session_[A-Za-z0-9]{8,60}$/.test(s) ? s : null; }
const sessionUrl = s => "https://claude.ai/code/" + s;
function runSession(n) {
  const run = App.store.runs[n], st = (App.store.prs[n] || {}).last_started;
  const mine = st && sessionId(st.session), theirs = run && sessionId(run.session);
  if (mine && (!run || !run.started_at || st.at > run.started_at)) return mine;
  return theirs || mine || null;
}
function reviewSession(n, rv) {
  if (!rv) return null;
  if (sessionId(rv.session)) return sessionId(rv.session);
  const run = App.store.runs[n], st = (App.store.prs[n] || {}).last_started;
  if (run && sessionId(run.session) && run.head_sha === rv.head_sha && run.status === "done") return sessionId(run.session);
  /* A review saved by an older reviewer carries no session. If this page started the run that produced it, that is the one. */
  if (st && sessionId(st.session) && rv.finished_at && st.at < rv.finished_at && minsBetween(st.at, rv.finished_at) < 30) return sessionId(st.session);
  return null;
}
const minsBetween = (a, b) => (new Date(b) - new Date(a)) / 60000;

/* ---------- starting a run ---------- */
async function startRun(n, kind, extra) {
  if (!App.cfg.triggerId) throw { code: "config", message: "No reviewer task is set for this page yet." };
  let res = await call(App.cfg.connectors.tasks, "fire_trigger", { trigger_id: App.cfg.triggerId, text: "kind=" + kind + " pr=" + prNum(n) + (isExt(n) ? " repo=" + refOf(n).owner + "/" + refOf(n).repo : "") + (extra ? " " + extra : "") });
  if (typeof res === "string") { try { res = JSON.parse(res); } catch (e) { res = null; } }
  await patchPrState(n, { last_started: { kind, at: new Date().toISOString(), session: sessionId(res && res.session_id) } }).catch(() => {});
  emit("store:prs");
}
/* A PR that is waiting for the reviewer and has no review for its current head gets one started, at most three per refresh. */
let autoBusy = false;
async function autoStart() {
  if (autoBusy || !App.mcp || !App.db || !App.cfg.triggerId || !App.at) return;
  autoBusy = true;
  try {
    let started = 0;
    for (const v of boardData().views) {
      if (started >= 3) break;
      /* Drafts are left alone unless the reviewer added the PR by hand: that is a request to look at it now. */
      if (v.group !== "you" || v.reason === "Reply needed" || v.rec.partial || (v.rec.draft && v.reason !== "Added by you")) continue;
      const s = reviewState(v.rec).state, st = App.store.prs[v.rec.n] || {}, m = minsSince(st.last_started && st.last_started.at);
      if ((s !== "none" && s !== "stale") || (m != null && m < 30)) continue;
      try { await startRun(v.rec.n, v.rec.mine ? "refresh" : "review"); started++; } catch (e) { break; }
    }
  } finally { autoBusy = false; }
}
function runButton(n, kind, label) {
  const st = App.store.prs[n] || {}, m = minsSince(st.last_started && st.last_started.at), busy = m != null && m < 3;
  const b = btn("btn sm", busy ? "Started" : label);
  b.disabled = busy || !App.mcp;
  if (busy) b.dataset.tip = "Started " + agoText(st.last_started.at) + ". A run takes a minute or two to appear.";
  b.onclick = async e => {
    e.stopPropagation(); b.disabled = true; b.textContent = "Starting…";
    /* A pressed button means "do it now", even when this commit already has a review. Automatic starts never force. */
    try { await startRun(n, kind, "force=1"); toast("Started for #" + n + ". A run takes a minute or two to appear."); }
    catch (err) { b.disabled = false; b.textContent = label; toast(errorCopy(errOf(err), "The reviewer task")); }
  };
  return b;
}
