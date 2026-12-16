// A review written in two passes: the page shows the description check, the review's position on other
// people's comments, the code-only first read, evidence and an example. An older review still renders.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const out = []; const ok = (n, c, x) => out.push((c ? 'PASS ' : 'FAIL ') + n + (c || !x ? '' : '  ' + x));
  const p = await b.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 }); const errs = []; p.on('pageerror', e => errs.push(String(e)));
  await p.goto('http://localhost:8765/index.html?case=full#pr-501'); await p.waitForFunction(() => typeof App !== 'undefined' && App.loadedOnce && !App.loading); await p.waitForTimeout(500);
  const old = await p.evaluate(() => ({ desc: !!document.getElementById('s-desc'), first: !!document.getElementById('s-first'), others: document.querySelector('#s-others .ph .asof')?.textContent }));
  ok('an older review shows none of the new parts', !old.desc && !old.first && old.others === 'Existing threads', JSON.stringify(old));
  await p.evaluate(() => {
    const rv = App.store.reviews[501], f = rv.findings;
    f[0].evidence = 'handlers/change.py:42 skips expired offers before the lookup.'; f[0].origin = 'code';
    f[0].live_on_merge = true; f[0].severity = 'should-fix';
    if (f[1]) { f[1].evidence = 'The description says nothing is written; change.py:60 saves the quote.'; f[1].origin = 'second pass'; f[1].description_mismatch = true; }
    rv.brief.scenario = { case: 'A partner asks to change seats on an expired offer.', before: 'Refused without a reason.', after: 'Refused with offer_expired.' };
    rv.description = { empty: false, summary: 'It matches the code except for one write it does not mention.', checks: [
      { kind: 'wrong', claim: 'Nothing is written yet.', actual: 'The quote is saved before the booking is loaded.', where: 'change.py:60', certainty: 'certain', finding: f[1] ? f[1].id : f[0].id },
      { kind: 'missing', claim: 'No mention of expired offers.', actual: 'Expired offers are skipped.', where: 'change.py:42', certainty: 'likely', finding: null }] };
    rv.first_read = { sealed_at: new Date().toISOString(), reading: ['The endpoint now checks the request before loading the booking.'], changes: [{ what: 'An expired offer is skipped.', path: 'services/seat_change/handlers/change.py' }],
      traced: ['Callers of load_booking in handlers/base.py: one, unchanged.'],
      findings: [{ id: 'd1', severity: 'question', comment: 'An expired offer is skipped here.', outcome: 'kept', finding: f[0].id, why: '' }, { id: 'd2', severity: 'nit', comment: 'The helper name is vague.', outcome: 'dropped', finding: null, why: 'The name matches the sibling module.', confirmed_in: 'handlers/base.py:12' }] };
    rv.others = [
      { by: 'baz-reviewer[bot]', bot: true, path: 'a/b.py', line: 3, url: 'https://github.com/acme/app/pull/501#r1', excerpt: 'Resolved point.', replies: 1, resolved: true },
      { by: 'coderabbitai[bot]', bot: true, path: 'a/change.py', line: 42, url: 'https://github.com/acme/app/pull/501#r2', excerpt: 'Expired offers are skipped.', replies: 0, resolved: false, stance: 'agree', note: 'change.py:42 does skip them.', finding: f[0].id },
      { by: 'jweber', bot: false, path: 'a/change.py', line: 9, url: 'https://github.com/acme/app/pull/501#r3', excerpt: 'This should be a class.', replies: 0, resolved: false, stance: 'disagree', note: 'One caller; a function is enough.' }];
    emit('data');
  });
  await p.waitForTimeout(600);
  const s = await p.evaluate(() => {
    const txt = id => (document.getElementById(id) || {}).innerText || '', order = [...document.querySelectorAll('.prmain > section, .prmain > .sugg')].map(x => x.id || x.className.split(' ')[0]);
    return { order, desc: txt('s-desc'), descFolded: document.getElementById('s-desc').classList.contains('collapsed'), others: txt('s-others'), othersFolded: document.getElementById('s-others').classList.contains('collapsed'),
      rows: [...document.querySelectorAll('#s-others .o-row')].map(r => r.querySelector('.who').firstChild.textContent + ':' + [...r.querySelectorAll('.o-stance .pill')].map(x => x.textContent).join('+')),
      firstFolded: document.getElementById('s-first').classList.contains('collapsed'), finding: document.querySelector('.finding').innerText, pills: [...document.querySelectorAll('.finding .f-h .pill')].map(x => x.textContent),
      what: txt('s-what'), banner: document.querySelector('.sugg .asof').textContent, risk: document.querySelector('#s-risk .asof') ? document.querySelector('#s-risk .asof').textContent : '' };
  });
  ok('description panel lists both differences, open', /2 differences/.test(s.desc) && /Says otherwise/.test(s.desc) && /Not mentioned/.test(s.desc) && /Likely, not certain/.test(s.desc) && !s.descFolded, s.desc.slice(0, 200));
  ok('description difference links to its finding', /Finding \d/.test(s.desc));
  ok("others: open comments first with the review's position, resolved last", JSON.stringify(s.rows) === JSON.stringify(['coderabbitai:The review agrees', 'jweber:The review disagrees', 'baz-reviewer:Resolved']) && /2 open · the review agrees with 1/.test(s.others) && !s.othersFolded, JSON.stringify(s.rows));
  ok('others and description sit right after the findings', s.order.indexOf('s-others') === s.order.indexOf('s-findings') + 1 && s.order.indexOf('s-desc') === s.order.indexOf('s-findings') + 2, s.order.join(','));
  ok('first read is at the bottom, folded', s.firstFolded && s.order[s.order.length - 1] === 's-first', s.order.join(','));
  ok('finding shows evidence, not the ticket line', /Evidence: handlers\/change\.py:42/.test(s.finding) && !/Checked against the ticket/.test(s.finding));
  ok('a description finding and a live-on-merge finding are tagged', s.pills.includes('Description mismatch') && s.pills.includes('Live on merge'), s.pills.join(','));
  ok('the example shows under before and after', /Example/i.test(s.what) && /Refused with offer_expired/.test(s.what));
  ok('banner and risk say how the review was made', /code read before the description/.test(s.banner) && /own reading of the code/.test(s.risk), s.banner + ' | ' + s.risk);
  await p.locator('#s-first .g-toggle').click(); await p.waitForTimeout(200);
  const first = await p.evaluate(() => document.getElementById('s-first').innerText);
  ok('first read opens: what it found and what became of each draft finding', /Behaviour changes found/i.test(first) && /Kept/.test(first) && /Dropped/.test(first) && /handlers\/base\.py:12/.test(first), first.slice(0, 200));
  await p.locator('#s-desc button:has-text("Finding")').first().click(); await p.waitForTimeout(300);
  ok('no page errors', !errs.length, errs.join(';'));
  await p.screenshot({ path: 'twopass.png', fullPage: true });
  console.log(out.join('\n')); await b.close();
  process.exit(out.some(l => l.startsWith('FAIL')) ? 1 : 0);
})().catch(e => { console.log('CRASH', String(e.message).slice(0, 600)); process.exit(1); });
