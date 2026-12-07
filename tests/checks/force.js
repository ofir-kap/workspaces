const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1280, height: 950 } });
  await p.goto('http://localhost:8765/index.html?case=full#pr-501'); await p.waitForFunction(() => typeof App !== 'undefined' && App.loadedOnce && !App.loading); await p.waitForTimeout(600);
  const auto = await p.evaluate(() => window.__calls.filter(c => c.tool === 'fire_trigger').map(c => c.input.text));
  await p.click('.sugg-acts button'); await p.waitForTimeout(600);
  const all = await p.evaluate(() => window.__calls.filter(c => c.tool === 'fire_trigger').map(c => c.input.text));
  console.log(JSON.stringify({ auto, button: all.slice(auto.length) })); await b.close();
})();
