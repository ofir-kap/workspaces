"use strict";
/* After a review is posted, the PR's author gets a Slack DM saying what happened: fixed wording, no AI.
   Who a GitHub login is on Slack is kept in config/slack. A match the reader has not confirmed yet is
   never written to: the preview asks first. A failed DM never undoes or hides a posted review. */
const Slack = (() => {
  const server = () => (App.cfg.connectors && App.cfg.connectors.slack) || "Slack";
  const key = login => String(login || "").toLowerCase();
  const person = login => (App.slack.users || {})[key(login)] || null;
  async function remember(login, p) {
    App.slack.users = Object.assign({}, App.slack.users, { [key(login)]: p });
    await saveDoc("config/slack", { users: App.slack.users });
  }
  const WORD = { APPROVE: "✅ Approved", COMMENT: "💬 Commented on", REQUEST_CHANGES: "↩️ Back to you, changes requested on" };
  /* The message in three pieces, so the preview can show it exactly as Slack will. */
  function parts(rec, event, comments) {
    const r = refOf(rec.n), title = cut(String(rec.title || "").replace(/[`*~<>\[\]]/g, ""), 160);
    return { lead: WORD[event] + " ", label: r.repo + "#" + r.num, url: rec.url || prUrl(rec.n), tail: (comments ? " (" + comments + (comments === 1 ? " comment)" : " comments)") : "") + (title ? ": " + title : "") };
  }
  const textOf = p => p.lead + "[" + p.label + "](" + p.url + ")" + p.tail;

  async function search(q) {
    const words = String(q || "").trim().split(/\s+/).filter(Boolean).slice(0, 3);
    if (!words.length) return [];
    let p = await call(server(), "slack_search_users", { keywords: words, natural_language_query: "", response_format: "concise", limit: 8 });
    if (typeof p === "string") { try { p = JSON.parse(p); } catch (e) { /* plain text */ } }
    const text = typeof p === "string" ? p : String((p && p.results) || ""), out = [];
    for (const line of text.split("\n")) {
      const m = /^\s*\d+\.\s+(.*?)\s+-\s+([UW][A-Z0-9]{7,})(?:\s+-\s+(\S+@\S+))?(?:\s+-\s+(.*))?$/.exec(line);
      if (m) out.push({ name: m[1], id: m[2], email: m[3] || "", title: (m[4] || "").trim() });
    }
    return out;
  }
  /* Never throws: the review is already posted when this runs. */
  async function send(p, text) {
    const at = new Date().toISOString();
    try { await call(server(), "slack_send_message", { channel_id: p.id, message: text }); return { ok: true, to: p.id, name: p.name, text, at }; }
    catch (e) { return { ok: false, to: p.id, name: p.name, text, at, error: errorCopy(errOf(e), "Slack") }; }
  }

  /* The DM block of the review preview. Returns null when there is nobody to tell (a bot's PR, or no connectors). */
  function section(rec, event, comments) {
    const login = rec.author;
    if (!login || isBot(login) || isMe(login) || !App.mcp) return null;
    const st = { on: true, picking: false, results: null, busy: false, err: "" };
    const box = el("div", "pv dm"), msg = parts(rec, event, comments);
    const who = p => p.name + (p.email ? " · " + p.email : "");
    function draw() {
      const p = person(login), ready = !!(p && p.confirmed);
      const head = el("div", "pv-h", ready ? "Slack DM to " + who(p) : "Slack DM to the author"), body = el("div", "pv-b dm-b");
      const line = el("div"), a = extLink(null, msg.label, msg.url); line.append(document.createTextNode(msg.lead), a, document.createTextNode(msg.tail)); body.append(line);
      if (p && !p.confirmed && !st.picking) {
        const ask = el("div", "notice warn dm-ask"); ask.append(el("span", null, "Is " + login + " on GitHub the same person as " + who(p) + " on Slack? Nothing is sent until you say so."));
        const row = el("div", "dm-row");
        row.append(btn("btn sm primary", "Yes, send to " + p.name, async () => { await remember(login, Object.assign({}, p, { confirmed: true })).catch(e => toast("Couldn't save: " + errOf(e).message)); draw(); }), btn("btn sm", "Someone else", () => { st.picking = true; draw(); }));
        ask.append(row); body.append(ask);
      }
      if (!p || st.picking) {
        const pick = el("div", "dm-pick"), form = el("form", "dm-row"), inp = el("input"), go = btn("btn sm", "Search Slack");
        pick.append(el("span", "asof", "Who is " + login + " on Slack? Pick once and the page remembers."));
        inp.type = "text"; inp.id = "dm-q"; inp.value = st.q != null ? st.q : login; inp.setAttribute("aria-label", "Search Slack for the author"); inp.oninput = () => { st.q = inp.value; };
        go.type = "submit"; form.autocomplete = "off"; form.append(inp, go);
        form.onsubmit = async e => {
          e.preventDefault(); if (st.busy) return; st.busy = true; st.err = ""; go.disabled = true; go.textContent = "Searching…";
          try { st.results = await search(inp.value); } catch (err) { st.results = null; st.err = errorCopy(errOf(err), "Slack"); }
          st.busy = false; draw();
        };
        pick.append(form);
        if (st.err) pick.append(el("div", "notice warn", st.err));
        if (st.results && !st.results.length) pick.append(el("span", "asof", "Nobody found. Try their first name."));
        for (const r of st.results || []) pick.append(btn("btn sm dm-hit", who(r) + (r.title ? " · " + r.title : ""), async () => { st.picking = false; st.results = null; await remember(login, { id: r.id, name: r.name, email: r.email, confirmed: true }).catch(e => toast("Couldn't save: " + errOf(e).message)); draw(); }));
        if (p && st.picking) pick.append(btn("btn sm quiet", "Cancel", () => { st.picking = false; draw(); }));
        body.append(pick);
      }
      if (ready && !st.picking) {
        const row = el("div", "dm-row"), lab = el("label", "dm-on"), cb = el("input"); cb.type = "checkbox"; cb.checked = st.on; cb.onchange = () => { st.on = cb.checked; };
        lab.append(cb, document.createTextNode(" Send this when the review is posted"));
        row.append(lab, btn("btn sm quiet", "Not " + p.name + "?", () => { st.picking = true; draw(); }));
        body.append(row);
      } else if (!st.picking && !p) { /* the picker above is the only control */ }
      box.replaceChildren(head, body);
    }
    draw();
    return { node: box, get() { const p = person(login); return p && p.confirmed && st.on ? { person: p, text: textOf(msg) } : null; } };
  }
  return { section, send, search, person, parts, textOf };
})();
