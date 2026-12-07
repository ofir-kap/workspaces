const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1280, height: 950 } }); const errs = []; p.on('pageerror', e => errs.push(String(e)));
  await p.goto('http://localhost:8765/index.html?case=full&live=late'); await p.waitForFunction(() => typeof App !== 'undefined' && App.loadedOnce && !App.loading); await p.waitForTimeout(3600);
  const count = t => p.evaluate(t => window.__calls.filter(c => c.tool === t).length, t);
  const s0 = { on: await p.evaluate(() => !!App.open.find(r => r.n === 504)), searches: await count('search_pull_requests'), lists: await count('list_pull_requests') };
  await p.evaluate(() => quickCheck()); await p.waitForTimeout(600);
  const s1 = { on: await p.evaluate(() => !!App.open.find(r => r.n === 504)), searches: await count('search_pull_requests'), lists: await count('list_pull_requests') };
  await p.evaluate(() => { window.__late = true; }); await p.evaluate(() => quickCheck()); await p.waitForFunction(() => !App.loading); await p.waitForTimeout(4200);
  const s2 = { on: await p.evaluate(() => { const r = App.open.find(r => r.n === 504); return !!(r && r.requested); }), card: await p.locator('#col-you .card:has-text("#504")').count(), searches: await count('search_pull_requests'), fired: await p.evaluate(() => window.__calls.filter(c => c.tool === 'fire_trigger').map(c => c.input.text)) };
  await p.evaluate(() => quickCheck()); await p.waitForTimeout(600);
  const s3 = { searches: await count('search_pull_requests') };
  console.log(JSON.stringify({ s0, s1, s2, s3, errs }, null, 0)); await b.close();
})();
