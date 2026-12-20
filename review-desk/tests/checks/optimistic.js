// A posted review moves its card at once; GitHub is read again behind it and has the last word.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const out = []; const ok = (n, c, x) => out.push((c ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : ''));
  const open = async () => { const p = await b.newPage({ viewport: { width: 1280, height: 950 } }); p.errs = []; p.on('pageerror', e => p.errs.push(String(e))); await p.goto('http://localhost:8765/index.html?case=full#pr-501'); await p.waitForFunction(() => typeof App !== 'undefined' && App.loadedOnce && findOpen(501) && !findOpen(501).partial); await p.waitForSelector('.vbar .seg'); return p; };
  const post = async (p, verdict) => { await p.locator('.vbar .seg button:has-text("' + verdict + '")').click(); await p.locator('.vbar .btn.primary').click(); await p.locator('.dlg button:has-text("Post review")').click(); await p.waitForSelector('.vbar.sent', { timeout: 15000 }); };
  const where = p => p.evaluate(() => { const r = findOpen(501), v = r && view(r); return { group: v && v.group, reason: v && v.reason, optimistic: !!(r && r.optimistic), expecting: !!App.expect['501'], toast: document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent }; });
  const column = p => p.evaluate(() => { const c = document.querySelector('.card[data-n="501"]'), col = c && c.closest('.col'); return col ? col.getAttribute('aria-label') : null; });

  // 1. GitHub is slow: the card is already in its new column while GitHub is still being read
  let p = await open();
  ok('before posting the card waits for the reviewer', (await where(p)).group === 'you');
  await p.evaluate(() => { window.__slow = 700; });
  await post(p, 'Approve');
  let w = await where(p);
  ok('moved to Approved before GitHub answered', w.group === 'approved' && w.optimistic && w.expecting, JSON.stringify(w));
  await p.evaluate(() => { location.hash = 'queue'; }); await p.waitForSelector('.card');
  ok('the queue shows it under Approved straight away', /^Approved/.test(await column(p) || ''), String(await column(p)));
  await p.waitForFunction(() => findOpen(501) && !findOpen(501).optimistic, null, { timeout: 20000 });
  w = await where(p);
  ok('GitHub confirmed it, and the card stayed', w.group === 'approved' && !w.optimistic && !/is under|does not show/.test(w.toast), JSON.stringify(w));
  const kept = await p.evaluate(() => view(settle(Object.assign({}, findOpen(501), { mine: null, requested: true }))).group);
  ok('an older answer arriving late does not move it back', kept === 'approved', kept);
  ok('no page errors (1)', !p.errs.length, p.errs.join(';')); await p.close();

  // 2. GitHub trails: what it returns does not show the review yet
  p = await open();
  await p.evaluate(() => { window.__lag = 501; });
  await post(p, 'Request changes');
  await p.waitForTimeout(4500);
  w = await where(p);
  ok('stays where it was put while GitHub does not show the review', w.group === 'author' && w.optimistic && w.expecting, JSON.stringify(w));
  await p.evaluate(() => refresh(true));
  w = await where(p);
  ok('a full refresh with the old state does not move it back', w.group === 'author' && w.expecting, JSON.stringify(w));
  await p.evaluate(() => { window.__lag = null; });
  await p.waitForFunction(() => findOpen(501) && !findOpen(501).optimistic, null, { timeout: 25000 });
  w = await where(p);
  ok('confirmed once GitHub catches up', w.group === 'author' && !/is under|does not show/.test(w.toast), JSON.stringify(w));
  ok('no page errors (2)', !p.errs.length, p.errs.join(';')); await p.close();

  // 3. GitHub disagrees: the author pushed a commit as the review landed
  p = await open();
  await p.evaluate(() => { window.__pushAfter = 501; window.__slow = 300; });
  await post(p, 'Approve');
  w = await where(p);
  ok('first shown where it was expected', w.group === 'approved' && w.optimistic, JSON.stringify(w));
  await p.waitForFunction(() => findOpen(501) && !findOpen(501).optimistic, null, { timeout: 20000 });
  w = await where(p);
  ok('then moved to where GitHub puts it', w.group === 'you' && w.reason === 'Changed after approval', JSON.stringify(w));
  ok('and a note says where it went', /#501 is under Waiting for you \(Changed after approval\)/.test(w.toast), w.toast);
  ok('no page errors (3)', !p.errs.length, p.errs.join(';')); await p.close();

  // 4. GitHub never shows it: after two minutes GitHub decides
  p = await open();
  await p.evaluate(() => { window.__lag = 501; });
  await post(p, 'Approve');
  await p.evaluate(() => { App.expect['501'].t -= 130000; return refreshOne(501); });
  w = await where(p);
  ok('after the wait the card is where GitHub puts it, with a note', w.group === 'you' && !w.expecting && /GitHub does not show your review yet/.test(w.toast), JSON.stringify(w));
  ok('no page errors (4)', !p.errs.length, p.errs.join(';')); await p.close();

  console.log(out.join('\n')); await b.close();
})();
