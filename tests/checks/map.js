const { chromium } = require('playwright'); const crypto = require('crypto');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1280, height: 950 }, deviceScaleFactor: 1 }); const errs = []; p.on('pageerror', e => errs.push(String(e)));
  await p.goto('http://localhost:8765/index.html?case=full#pr-501'); await p.waitForFunction(() => typeof App !== 'undefined' && App.loadedOnce && !App.loading); await p.waitForTimeout(600);
  await p.locator('#s-map .g-toggle').click(); await p.waitForTimeout(300);
  const links = await p.evaluate(() => [...document.querySelectorAll('#s-map a.path')].map(a => ({ text: a.textContent, href: a.href, target: a.target })));
  const ok = links.length > 0 && links.every(l => l.href === 'https://github.com/acme/app/pull/501/files#diff-' + crypto.createHash('sha256').update(l.text).digest('hex') && l.target === '_blank');
  console.log(JSON.stringify({ ok, n: links.length, first: links[0], errs })); await b.close();
})();
