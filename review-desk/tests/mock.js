/* Test double for window.claude. All values are invented. */
(function () {
  const q = new URLSearchParams(location.search), CASE = q.get("case") || "full";
  const now = Date.now(), iso = m => new Date(now - m * 60000).toISOString();
  window.__calls = []; window.__fail = null; window.__docs = {};
  const ME = "sam-r";
  const U = l => ({ login: l });
  const PR = (n, title, author, head, base, sha, extra) => Object.assign({ number: n, title, body: "", state: "open", draft: false, merged: false, html_url: "https://github.com/acme/app/pull/" + n, user: U(author), labels: [], requested_reviewers: [], head: { ref: head, sha }, base: { ref: base, sha: "b0" }, additions: 120 + n % 50, deletions: 20 + n % 9, changed_files: 3 + n % 5, created_at: iso(5000), updated_at: iso(300) }, extra || {});
  const prs = CASE === "empty" ? {} : {
    501: PR(501, "feat: ABC-101 seat change checks the request and loads the booking", "dana-k", "stack/a", "develop", "s501", { requested_reviewers: ["jweber", ME], labels: ["migrations"] }),
    502: PR(502, "feat: ABC-101 seat change refuses a booking that changed since the quote", "dana-k", "stack/b", "stack/a", "s502", { requested_reviewers: [ME] }),
    503: PR(503, "fix: ABC-202 refund the fare tax when the carrier waives the penalty", "eroth", "fix/tax", "develop", "c3", { requested_reviewers: [ME] }),
    504: PR(504, "refactor(parser): shorten the baggage allowance parser [refactor-bot]", "mlind", "bot/parser", "develop", "s504", { requested_reviewers: [ME], labels: ["refactor-bot", "ai-generated"] }),
    590: PR(590, "feat: ABC-900 a PR nobody asked you to review", "noam-r", "feat/extra", "develop", "s590"),
    505: PR(505, "feat: ABC-303 emit the exchange_declined event", "mlind", "feat/declined", "develop", "s505"),
    506: PR(506, "fix: ABC-404 skip infant fares when the rule has no fare amount", "pnair", "fix/infant", "develop", "n2"),
    507: PR(507, "feat: ABC-505 check the void window for partially flown tickets", "pnair", "feat/void", "develop", "s507"),
    508: PR(508, "ci: cache the lint environment between runs", "jweber", "ci/cache", "develop", "s508"),
  };
  const RVW = (who, state, m, commit) => ({ id: Math.round(m * 7), state, html_url: "https://github.com/acme/app/pull/1#r", user: U(who), commit_id: commit, submitted_at: iso(m) });
  const reviews = {
    501: [RVW("coderabbitai[bot]", "APPROVED", 900, "s501"), RVW("baz-app[bot]", "APPROVED", 880, "s501")],
    502: [RVW("coderabbitai[bot]", "COMMENTED", 800, "s502")],
    503: [RVW(ME, "COMMENTED", 2900, "c1"), RVW("pnair", "APPROVED", 2000, "c2"), RVW("coderabbitai[bot]", "APPROVED", 500, "c3")],
    504: [RVW("baz-app[bot]", "APPROVED", 600, "s504")],
    505: [RVW(ME, "CHANGES_REQUESTED", 2880, "s505"), RVW("jweber", "CHANGES_REQUESTED", 2000, "s505")],
    506: [RVW(ME, "APPROVED", 360, "n1"), RVW("eroth", "APPROVED", 300, "n1")],
    507: [RVW(ME, "APPROVED", 2880, "s507")],
    508: [],
  };
  const TC = (author, body, m, id, path, line) => ({ body, path, line, original_line: line, author, created_at: iso(m), updated_at: iso(m), html_url: "https://github.com/acme/app/pull/507#discussion_r" + id });
  const threads = { 507: [{ id: "PRRT_x1", is_resolved: false, is_outdated: false, comments: [TC(ME, "Should this use the ticketing office cutoff, not UTC?", 2880, 9001, "services/void/window.py", 44), TC("pnair", "It's intended for now. All current offices use UTC cutoffs. I can add a follow-up ticket for per-office cutoffs if you want.", 180, 9002, "services/void/window.py", 44)] },
    { id: "PRRT_x2", is_resolved: true, comments: [TC("baz-reviewer", "Bot finding", 3000, 9003, "a.py", 3)] }] };
  const comments = { 508: [{ id: 7001, body: "<!-- bot -->Summary", html_url: "https://github.com/acme/app/pull/508#issuecomment-7001", user: U("coderabbitai[bot]"), created_at: iso(400) }, { id: 7002, body: "@" + ME + " can you confirm the cache key should include the Python version?", html_url: "https://github.com/acme/app/pull/508#issuecomment-7002", user: U("jweber"), created_at: iso(40) }] };
  const commits = { 503: [{ sha: "c1" }, { sha: "c2" }, { sha: "c3" }], 506: [{ sha: "n0" }, { sha: "n1" }, { sha: "n2" }] };
  const checks = n => ({ total_count: 2, check_runs: [{ id: 1, name: "tests", status: n === 502 ? "in_progress" : "completed", conclusion: n === 504 ? "failure" : n === 502 ? null : "success" }, { id: 2, name: "lint", status: "completed", conclusion: "success" }] });
  const item = p => ({ number: p.number, title: p.title, state: p.state, user: p.user, labels: p.labels.map(name => ({ name })), draft: false, created_at: p.created_at, updated_at: p.updated_at, html_url: p.html_url, pull_request: {} });
  const closedItem = (n, title, author, m, merged) => ({ number: n, title, state: "closed", user: U(author), labels: [], draft: false, created_at: iso(9000), updated_at: iso(m), closed_at: iso(m), html_url: "https://github.com/acme/app/pull/" + n, pull_request: { merged_at: merged ? iso(m) : null } });
  const searchSets = CASE === "empty" ? {} : {
    "review-requested": [501, 502, 503, 504], "reviewed-by": [503, 505, 506, 507], "mentions": [508],
    mw: [closedItem(490, "fix: ABC-606 cut cancellation alert noise", "eroth", 200, true)], done: [closedItem(480, "feat: ABC-707 store the waiver template with the quote", "dana-k", 1500, true), closedItem(470, "chore: drop the unused fare cache flag", "mlind", 4000, false)],
  };
  const jira = { "ABC-101": { Product: { value: [{ value: "Exchange" }] }, Squad: { value: { value: "DeepFlow" } }, epic: "Seat change for partners" }, "ABC-202": { Squad: { value: { value: "DeepFlow" } }, epic: "Waiver handling" }, "ABC-303": { Product: { value: [{ value: "Exchange" }] }, epic: "Exchange events" }, "ABC-404": { Product: { value: [{ value: "Fare rules" }] }, epic: "Child and infant fares" }, "ABC-505": { Product: { value: [{ value: "Cancellation" }] }, epic: "Void window coverage" }, "ABC-606": { Product: { value: [{ value: "Cancellation" }] }, epic: "Alert noise" }, "ABC-707": { Product: { value: [{ value: "Exchange" }] }, epic: "Waiver templates" } };
  let pending = {};   // n -> [comments] while a draft exists

  async function tool(server, name, input) {
    window.__calls.push({ server, tool: name, input, t: Date.now() });
    const f = window.__fail;
    if (f && f.tool === name && (!f.method || f.method === input.method)) { f.seen = (f.seen || 0) + 1; if (f.always || f.seen === (f.nth || 1)) { if (f.once !== false) window.__fail = null; throw { code: f.code || "tool_error", message: f.message || "Validation Failed: line must be part of the diff", retryable: false }; } }
    if (CASE === "denied" && server === "GitHub") throw { code: "needs_reauth", message: "token expired", server: "GitHub" };
    if (server === "GitHub") {
      if (name === "get_me") return { login: ME };
      if (name === "list_pull_requests") { if (q.get("live") === "fail") throw { code: "tool_error", message: "boom" }; return q.get("live") && !(q.get("live") === "late" && !window.__late) ? [{ number: 504, title: prs[504].title, draft: false, html_url: prs[504].html_url, user: prs[504].user, requested_reviewers: [ME], updated_at: prs[504].updated_at }, { number: 506, title: "x", html_url: prs[506].html_url, user: prs[506].user, updated_at: prs[506].updated_at }] : []; }
      if (name === "search_pull_requests") {
        const s = input.query; let list = [];
        if (/is:merged/.test(s)) list = searchSets.mw || []; else if (/is:closed/.test(s)) list = searchSets.done || [];
        else { const k = /review-requested:/.test(s) ? "review-requested" : /reviewed-by:/.test(s) ? "reviewed-by" : "mentions"; list = (searchSets[k] || []).filter(n => !(q.get("live") && k === "review-requested" && n === 504)).map(n => item(prs[n])); }
        return { total_count: list.length, incomplete_results: false, items: list };
      }
      const n = input.pullNumber || input.issue_number;
      if (name === "pull_request_read") {
        if (CASE === "full" && n === 504 && input.method === "get_reviews" && !window.__allow504) throw { code: "server_unavailable", message: "upstream timeout", retryable: true };
        /* __slow: every read takes this long. __lag: this PR is still served as it was before the reviewer's last review. */
        if (window.__slow) await new Promise(r => setTimeout(r, window.__slow));
        const lag = window.__lag === n;
        if (input.method === "get") return lag ? Object.assign({}, prs[n], { requested_reviewers: [...new Set(prs[n].requested_reviewers.concat([ME]))] }) : prs[n];
        if (input.method === "get_reviews") return (reviews[n] || []).filter(r => !(lag && r.just_posted)).concat(pending[n] ? [{ id: 1, state: "PENDING", user: U(ME), commit_id: prs[n].head.sha, submitted_at: null }] : []);
        if (input.method === "get_review_comments") return { review_threads: threads[n] || [], totalCount: (threads[n] || []).length, pageInfo: { hasNextPage: false } };
        if (input.method === "get_comments") return comments[n] || [];
        if (input.method === "get_check_runs") return checks(n);
        if (input.method === "get_commits") return commits[n] || [];
      }
      if (name === "pull_request_review_write") {
        if (input.method === "create") { pending[n] = []; return "pending pull request created"; }
        if (input.method === "delete_pending") { delete pending[n]; return "pending pull request review successfully deleted"; }
        if (input.method === "submit_pending") { reviews[n] = (reviews[n] || []).concat([RVW(ME, input.event === "APPROVE" ? "APPROVED" : input.event === "REQUEST_CHANGES" ? "CHANGES_REQUESTED" : "COMMENTED", 0, prs[n].head.sha)].map(r => Object.assign(r, { just_posted: true })));
          /* __pushAfter: the author pushes a commit right after the review lands. */
          if (window.__pushAfter === n) { const old = prs[n].head.sha; commits[n] = [{ sha: old }, { sha: old + "b" }]; prs[n] = Object.assign({}, prs[n], { head: Object.assign({}, prs[n].head, { sha: old + "b" }) }); }
          prs[n].requested_reviewers = prs[n].requested_reviewers.filter(x => x !== ME); delete pending[n]; return "pending pull request review successfully submitted"; }
        if (input.method === "resolve_thread") { for (const k in threads) for (const t of threads[k]) if (t.id === input.threadId) t.is_resolved = true; return "resolved"; }
      }
      if (name === "add_comment_to_pending_review") { pending[n].push(input); return "pull request review comment successfully added to pending review"; }
      if (name === "add_reply_to_pull_request_comment") { for (const t of threads[n] || []) if (/_r(\d+)/.exec(t.comments[0].html_url)[1] === String(input.commentId)) t.comments.push(TC(ME, input.body, 0, 9900, t.comments[0].path, t.comments[0].line)); return { id: 9900 }; }
      if (name === "add_issue_comment") { (comments[n] = comments[n] || []).push({ id: 7900, body: input.body, html_url: "https://github.com/acme/app/pull/" + n + "#issuecomment-7900", user: U(ME), created_at: iso(0) }); return { id: 7900 }; }
    }
    if (server === "atlassian") { const t = jira[input.issueIdOrKey]; if (!t) throw { code: "tool_error", message: "Issue does not exist" }; return { data: { key: input.issueIdOrKey, fields: { summary: "Ticket " + input.issueIdOrKey, parent: { key: "ABC-1", fields: { summary: t.epic } }, customFields: { Product: t.Product, Squad: t.Squad } } } }; }
    if (server === "Slack" && name === "slack_search_users") { (window.__slackQ = window.__slackQ || []).push(input); return { results: "# Search Results for: \n\n## Users (2 results)\n1. Dana K - U0DANA00001 - dana@example.com - Engineer\n2. Dan Other - U0DANO00002 - dan.other@example.com\n", pagination_info: "End" }; }
    if (server === "Slack" && name === "slack_send_message") { (window.__slackSent = window.__slackSent || []).push(input); if (window.__slackFail) throw { code: "tool_error", message: "channel_not_found" }; return { message_link: "https://example.slack.com/x" }; }
    if (server === "Claude Code Remote" && name === "fire_trigger") return { session_id: "cse_012F9GPTESTtest1234" };
    throw { code: "bad_request", message: "unmocked " + server + "/" + name };
  }
  const mcp = { callTool: async (s, t, i) => ({ payload: JSON.parse(JSON.stringify(await tool(s, t, i))) }), listTools: async () => ({ servers: [] }) };

  /* db */
  const docs = window.__docs, subs = [];
  const fire = () => subs.forEach(s => s());
  const snapDoc = (path) => ({ id: path.split("/").pop(), exists: path in docs, data: () => docs[path], metadata: {} });
  const db = {
    doc: path => ({ id: path.split("/").pop(), path, get: async () => snapDoc(path), set: async d => { docs[path] = JSON.parse(JSON.stringify(d)); setTimeout(fire, 0); }, update: async d => { Object.assign(docs[path], d); setTimeout(fire, 0); }, delete: async () => { delete docs[path]; setTimeout(fire, 0); } }),
    collection: name => ({ onSnapshot: (cb) => { const run = () => { const list = Object.keys(docs).filter(p => p.startsWith(name + "/") && p.split("/").length === name.split("/").length + 1).map(snapDoc); cb({ docs: list, size: list.length, empty: !list.length }); }; subs.push(run); setTimeout(run, 0); return () => {}; } }),
  };
  docs["config/app"] = { triggerId: "trig_test", repo: "acme/app", me: ME, jiraSite: "example.atlassian.net" };
  if (CASE !== "empty") {
    const snip = (a, hit) => a.map((t, i) => ({ n: 40 + i, text: t, hit: 40 + i === hit }));
    docs["reviews/501"] = { pr: 501, repo: "acme/app", url: "https://github.com/acme/app/pull/501", head_sha: "s501", kind: "review", status: "ready", finished_at: iso(600), skill_version: "1", title: prs[501].title, author: "dana-k", jira: ["ABC-101"], stacked_on: null, size: { additions: 121, deletions: 26, files: 4 }, requested_from_me_at: iso(1620),
      verdict_line: "1 thing to check · 1 nit", read_minutes: 9,
      brief: { what: ["Adds request checks to the seat-change endpoint.", "It now loads the booking before answering, where it used to refuse straight away.", "Nothing is written yet; the next PR in the stack does that."], before: "Every seat-change request was refused without looking at the booking.", after: "A bad request is refused with a specific reason; a good one loads the booking, then is refused.", flow: ["Partner sends a change request", "Check the quote and the offer", "Load the booking", "Answer not_supported"], flow_changed: [1, 2], risk: { reversibility: "immediately-reversible", recovery: "Revert the PR. Nothing is written, so no cleanup.", could_break: ["A valid quote refused as not found if the offer lookup misses.", "One extra booking read per request."] } },
      ticket: { key: "ABC-101", summary: "Seat change flow", intent: "Check the quote and the chosen offer before touching the booking, and refuse with a specific reason." },
      map: [{ group: "core", note: "read closely", files: [{ path: "services/seat_change/handlers/change.py", additions: 80, deletions: 12, note: "The new checks and the booking load." }, { path: "services/seat_change/handlers/base.py", additions: 30, deletions: 10, note: "Quote checks moved here so both endpoints share them." }] }, { group: "tests", note: "check coverage", files: [{ path: "tests/seat_change/test_change.py", additions: 61, deletions: 0, note: "Covers each refusal. Nothing for an expired offer." }] }, { group: "docs", note: "skim", files: [{ path: "docs/seat_change.md", additions: 9, deletions: 0, note: "Describes the new refusals." }] }],
      findings: [
        { id: "f1", n: 1, severity: "should-fix", path: "services/seat_change/handlers/change.py", line: 42, side: "RIGHT", snippet: snip(["def _find_option(self, offers, offer_id):", "    for offer in offers:", "        if offer.is_expired(now):", "            continue", "        for option in offer.options:"], 42), comment: "An expired offer is skipped here, so a request for an option in it gets offer_not_found, not offer_expired. Is that intended?", intent_check: "The ticket asks for offer_expired when the chosen option's offer has expired.", duplicate_of: null, default: "keep", status: "active" },
        { id: "f2", n: 2, severity: "nit", path: "tests/seat_change/test_change.py", line: 40, side: "RIGHT", snippet: snip(["def test_change_refuses_unknown_offer(client):", "    response = client.post(URL, json=request())"], 40), comment: "Nit: no test for an expired offer.", intent_check: "No conflict with the ticket.", duplicate_of: null, default: "keep", status: "active" },
        { id: "f3", n: 3, severity: "question", path: "services/seat_change/handlers/base.py", line: 41, side: "RIGHT", snippet: snip(["class BaseHandler:", "    def initialize(self, quotes):", "        self._quotes = quotes"], 41), comment: "The repository is now injected for every handler, including quote. Is the extra dependency fine there?", intent_check: "Not covered by the ticket.", duplicate_of: { by: "coderabbitai[bot]", bot: true, url: "https://github.com/acme/app/pull/501#discussion_r1", excerpt: "QuoteHandler no longer needs the repository but still receives it." }, default: "drop", status: "active" },
        { id: "f4", n: 4, severity: "question", general: true, path: null, line: null, side: "RIGHT", snippet: [], comment: "The description says nothing is written, but the stack's next PR claims the quote. Worth one line on how a half-merged stack behaves.", intent_check: "Not covered by the ticket.", duplicate_of: null, default: "keep", status: "active" }],
      checked: ["The quote checks behave the same for the offer endpoint after the move.", "No GDS write happens before the checks pass."],
      others: [{ by: "baz-reviewer[bot]", bot: true, path: "services/seat_change/handlers/change.py", line: 60, excerpt: "Session cleanup failure can replace the result.", url: "https://github.com/acme/app/pull/501#discussion_r2", replies: 2 }, { by: "jweber", bot: false, path: null, line: null, excerpt: "Can we split the refactor commit out?", url: "https://github.com/acme/app/pull/501#issuecomment-3", replies: 0 }],
      since_last: null, reply_drafts: [] };
    docs["runs/502"] = { pr: 502, kind: "review", status: "running", head_sha: "s502", started_at: iso(1) };
    docs["reviews/503"] = { pr: 503, head_sha: "c1", kind: "review", status: "ready", finished_at: iso(2950), verdict_line: "1 probable bug · 2 nits", read_minutes: 5, brief: { what: ["Refunds the fare tax when the carrier waives the penalty."], before: "Tax kept.", after: "Tax refunded.", flow: [], flow_changed: [], risk: { reversibility: "flag-reversible", recovery: "Turn the flag off.", could_break: [] } }, map: [], findings: [], others: [],
      since_last: { last_review: { state: "COMMENTED", at: iso(2900), commit: "c1" }, summary: ["The waiver check moved before the tax calculation."], my_comments: [{ url: "https://github.com/acme/app/pull/503#discussion_r5", excerpt: "This skips the tax for partial waivers too.", state: "addressed", note: "Now checks the waiver is full." }, { url: "https://github.com/acme/app/pull/503#discussion_r6", excerpt: "Please add a test for a partial waiver.", state: "not_addressed", note: "No new test in the diff." }] }, reply_drafts: [] };
    docs["reviews/507"] = { pr: 507, head_sha: "s507", kind: "review", status: "ready", finished_at: iso(100), verdict_line: "No blocking findings", read_minutes: 4, brief: { what: ["Checks the void window for partially flown tickets."], before: "", after: "", flow: [], flow_changed: [], risk: { reversibility: "immediately-reversible", recovery: "", could_break: [] } }, map: [], findings: [], others: [], since_last: null,
      reply_drafts: [{ id: "r9002", comment_id: 9002, where: "thread", path: "services/void/window.py", line: 44, url: "https://github.com/acme/app/pull/507#discussion_r9002", from: "pnair", excerpt: "It's intended for now.", draft: "Fine for now. Please open the follow-up ticket so it isn't lost." }] };
  }
  const user = { id: async () => "u_test", isOwner: async () => true, canEdit: async () => true, can: async () => true, me: async () => ({ id: "u_test", name: "" }) };
  window.claude = { use: async name => name === "db" ? (CASE === "nodb" ? null : db) : name === "mcp" ? mcp : name === "user" ? user : null };
})();
