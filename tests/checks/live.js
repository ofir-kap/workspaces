const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const out = [];
  for (const mode of ['', '&live=1', '&live=fail']) {
    const p = await b.newPage({ viewport: { width: 1280, height: 950 }, deviceScaleFactor: 1 }); const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.goto('http://localhost:8765/index.html?case=full' + mode); await p.waitForFunction(() => typeof App !== 'undefined' && App.loadedOnce && !App.loading); await p.waitForTimeout(400);
    out.push(mode + ' ' + JSON.stringify(await p.evaluate(() => ({ you: [...document.querySelectorAll('#col-you .card')].length, has504: !!App.open.find(r => r.n === 504 && r.requested), req: App.src.req.map(x => x.n), liveErr: App.liveErr && App.liveErr.message, banner: (document.querySelector('.banner, .notice.warn') || {}).innerText || '' }))) + ' errs=' + errs.length);
    await p.close();
  }
  console.log(out.join('\n')); await b.close();
})();
