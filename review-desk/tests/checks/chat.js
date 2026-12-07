const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1280, height: 950 }, deviceScaleFactor: 1 });
  const errs = []; p.on('pageerror', e => errs.push(String(e))); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  const base = 'http://localhost:8765/index.html';
  await p.goto(base); await p.waitForTimeout(4000);
  const prs = await p.evaluate(() => ({ open: App.open.map(r => [r.n, reviewState(r).state, reviewSession(r.n, App.store.reviews[r.n])]), reviews: Object.keys(App.store.reviews) }));
  const withRv = prs.open.find(x => x[1] === 'ready' || x[1] === 'stale');
  const n = 501;
  await p.goto(base + '#pr-' + n); await p.waitForTimeout(1000);
  const before = await p.evaluate(() => ({ acts: document.querySelector('.sugg-acts') && document.querySelector('.sugg-acts').innerText, link: (document.querySelector('.sugg-acts a') || {}).href || null, findingBtns: [...document.querySelectorAll('.finding .f-acts')][0] && [...document.querySelectorAll('.finding .f-acts')][0].innerText.replace(/\n/g, ' | '), discuss: !!document.getElementById('s-discuss') }));
  // give the review a session, as reviewer v5 will
  await p.evaluate(n => { App.store.reviews[n].session = 'session_0EXAMPLEexample0000001'; emit('data'); }, n);
  await p.waitForTimeout(600);
  const after = await p.evaluate(() => ({ acts: document.querySelector('.sugg-acts').innerText.replace(/\n/g, ' | '), link: document.querySelector('.sugg-acts a').href, target: document.querySelector('.sugg-acts a').target }));
  // start a re-review from the page: the session id from the fire result is kept
  await p.evaluate(n => { delete App.store.reviews[n].session; }, n);
  await p.click('.sugg-acts button'); await p.waitForTimeout(800);
  const started = await p.evaluate(n => ({ last: App.store.prs[n] && App.store.prs[n].last_started, state: reviewState(findOpen(n)).state, run: runSession(n), watch: [...document.querySelectorAll('a')].filter(a => /Watch the run/.test(a.textContent)).map(a => a.href) }), n);
  console.log(JSON.stringify({ before, after, started }));
  await b.close();
})();
