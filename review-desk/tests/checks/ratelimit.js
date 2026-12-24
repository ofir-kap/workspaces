// Posting is spaced out, a step refused with 429 is tried again after a wait, and background reads stay off meanwhile.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const out = []; const ok = (n, c, x) => out.push((c ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : ''));
  const open = async () => { const p = await b.newPage({ viewport: { width: 1280, height: 950 } }); p.errs = []; p.on('pageerror', e => p.errs.push(String(e))); await p.goto('http://localhost:8765/index.html?case=full#pr-501'); await p.waitForFunction(() => typeof App !== 'undefined' && App.loadedOnce && !App.loading && findOpen(501) && !findOpen(501).partial); await p.evaluate(() => { App.cfg.rateWaits = [2, 1]; window.__calls.length = 0; }); return p; };
  const preview = (p, inline) => p.evaluate(n => {
    const kept = Array.from({ length: n }, (_, i) => ({ id: 'k' + i, path: 'services/seat_change/handlers/change.py', line: 60 + i, text: 'Comment ' + i }));
    window.__done = null;
    openReviewPreview({ rec: findOpen(501), event: 'COMMENT', summary: '', kept, general: [], dropped: 0, stale: false, onDone: r => { window.__done = r; } });
  }, inline);
  const writes = p => p.evaluate(() => window.__calls.filter(c => c.tool === 'pull_request_review_write' || c.tool === 'add_comment_to_pending_review').map(c => ({ what: c.input.method || 'comment', t: c.t })));
  const count = (p, tool, method) => p.evaluate(([t, m]) => window.__calls.filter(c => c.tool === t && (!m || c.input.method === m)).length, [tool, method]);

  // 1. the steps are spaced, and nothing is read in the background while posting
  let p = await open(); await preview(p, 2);
  await p.locator('.dlg button:has-text("Post review")').click();
  await p.waitForTimeout(600);
  const during = await p.evaluate(async () => { const before = window.__calls.length; await refresh(false); await quickCheck(); return { added: window.__calls.filter((c, i) => i >= before && (c.tool === 'search_pull_requests' || c.tool === 'list_pull_requests')).length, posting: App.posting }; });
  ok('no background reads while a review is being posted', during.added === 0 && during.posting === 1, JSON.stringify(during));
  await p.waitForFunction(() => window.__done, null, { timeout: 15000 });
  let w = await writes(p);
  const gaps = w.slice(1).map((x, i) => x.t - w[i].t);
  ok('four writes, at least about a second apart', w.length === 4 && gaps.every(g => g >= 950), w.map(x => x.what).join(',') + ' gaps=' + gaps.join(','));
  const readsAt = await p.evaluate(() => { const sub = window.__calls.find(c => c.input.method === 'submit_pending').t; return window.__calls.filter(c => c.tool === 'pull_request_read' && c.t >= sub).map(c => [c.input.method, c.t - sub]); });
  await p.waitForFunction(() => findOpen(501) && !findOpen(501).optimistic, null, { timeout: 15000 });
  const after = await p.evaluate(() => { const sub = window.__calls.find(c => c.input.method === 'submit_pending').t; return window.__calls.filter(c => c.tool === 'pull_request_read' && c.t >= sub).map(c => [c.input.method, c.t - sub]); });
  ok('nothing is read straight after the post', readsAt.length === 0, JSON.stringify(readsAt));
  ok('the first read afterwards is one small one, about two seconds later', after.length >= 2 && after[0][0] === 'get_reviews' && after[0][1] >= 1900 && after[1][1] >= after[0][1], JSON.stringify(after.slice(0, 3)));
  ok('posting is over', await p.evaluate(() => App.posting === 0));
  ok('no page errors (1)', !p.errs.length, p.errs.join(';')); await p.close();

  // 2. one step refused with 429: the page waits and carries on by itself
  p = await open(); await preview(p, 2);
  await p.evaluate(() => { window.__fail = { tool: 'add_comment_to_pending_review', nth: 2, code: 'tool_error', message: 'failed to add comment: 429 Too Many Requests' }; });
  await p.locator('.dlg button:has-text("Post review")').click();
  await p.waitForSelector('.dlg .notice:has-text("asked the page to slow down")', { timeout: 10000 });
  ok('the wait is shown with a countdown', /Continuing in \d+ s/.test(await p.locator('.dlg').innerText()));
  ok('background reads are held back for a minute after a 429', await p.evaluate(async () => { const before = window.__calls.length; await refresh(false); return window.__calls.length === before && App.quietUntil > Date.now(); }));
  await p.waitForFunction(() => window.__done, null, { timeout: 20000 });
  ok('it finished without help: three tries for two comments, one submit', await count(p, 'add_comment_to_pending_review') === 3 && await count(p, 'pull_request_review_write', 'submit_pending') === 1 && await count(p, 'pull_request_review_write', 'create') === 1);
  ok('no page errors (2)', !p.errs.length, p.errs.join(';')); await p.close();

  // 3. refused every time: it stops, says why, and Retry continues from the same step
  p = await open(); await preview(p, 1);
  await p.evaluate(() => { window.__fail = { tool: 'pull_request_review_write', method: 'submit_pending', always: true, once: false, code: 'tool_error', message: '429 Too Many Requests' }; });
  await p.locator('.dlg button:has-text("Post review")').click();
  await p.waitForSelector('.dlg button:has-text("Retry the rest")', { timeout: 20000 });
  const text = await p.locator('.dlg').innerText();
  ok('after two waits it stops and says why', /too many requests were sent/.test(text) && /press Retry the rest/.test(text) && !/may still have gone through/.test(text), text.replace(/\n/g, ' | ').slice(0, 200));
  ok('three tries were made', await count(p, 'pull_request_review_write', 'submit_pending') === 3);
  await p.evaluate(() => { window.__fail = null; });
  await p.locator('.dlg button:has-text("Retry the rest")').click();
  await p.waitForFunction(() => window.__done, null, { timeout: 15000 });
  ok('retry submits, and the comment was added only once', await count(p, 'add_comment_to_pending_review') === 1 && await count(p, 'pull_request_review_write', 'create') === 1);
  ok('no page errors (3)', !p.errs.length, p.errs.join(';')); await p.close();

  console.log(out.join('\n')); await b.close();
})();
