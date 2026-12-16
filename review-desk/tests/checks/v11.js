// A review written by skill version 11: the suggestion never says "approve" or "safe", known risks are listed,
// what was not covered is shown, and the new positions on other people's comments have their labels.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const out = []; const ok = (n, c, x) => out.push((c ? 'PASS ' : 'FAIL ') + n + (c || !x ? '' : '  ' + x));
  const p = await b.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 }); const errs = []; p.on('pageerror', e => errs.push(String(e)));
  await p.goto('http://localhost:8765/index.html?case=full#pr-501'); await p.waitForFunction(() => typeof App !== 'undefined' && App.loadedOnce && !App.loading); await p.waitForTimeout(500);
  await p.evaluate(() => {
    const rv = App.store.reviews[501], f = rv.findings;
    for (const x of f) { x.severity = 'nit'; x.evidence = 'handlers/change.py:42 shows it.'; }
    f[0].status = 'withdrawn'; f[0].withdrawn_why = 'The caller already checks expiry (handlers/base.py:30)';
    rv.recommendation = { verdict: 'no_blocking_findings', reason: 'Only nits are open; callers and stored data were traced.' };
    rv.verdict_line = 'No blocking findings · 1 nit · 1 known risk · 1 claim not verifiable · 1 file not read';
    rv.overflow = 3;
    rv.known_risks = [{ risk: 'A retry can save the quote twice.', here: 'handlers/change.py:60', precedent: 'handlers/cancel.py:88', raised_by: 'jweber' }];
    rv.first_read = { sealed_at: new Date().toISOString(), blind: true, by: 'subagent', reading: ['The endpoint now checks the request before loading the booking.'], changes: [], no_change_reason: 'Pure reordering of two independent checks.',
      traced: ['Callers of load_booking in handlers/base.py: one, unchanged.'], answers: { callers: 'One caller, unchanged.', new_reads_old: 'Nothing stored.', old_reads_new: 'Nothing written.', failure_paths: 'Returns offer_expired.', outside_gate: 'All of it.' },
      files_read: { full: 2, 'changed functions': 1, 'diff only': 0 }, not_read: ['data/table.csv'],
      findings: [{ id: 'd1', severity: 'nit', comment: 'The helper name is vague.', outcome: 'stated_by_author', finding: null, why: 'The name is kept for parity with cancel.' }] };
    rv.others = [
      { where: 'thread', by: 'jweber', bot: false, path: 'a/change.py', line: 60, url: 'https://github.com/acme/app/pull/501#r3', excerpt: 'A retry saves twice.', replies: 0, resolved: false, stance: 'valid_not_this_pr', note: 'Cancel does the same.' },
      { where: 'review', by: 'priya-n', bot: false, path: null, line: null, url: 'https://github.com/acme/app/pull/501#rv', excerpt: 'Looks good to me.', replies: 0, resolved: false, stance: 'no_claim', note: 'No claim about the code.' },
      { where: 'thread', by: 'omar-t', bot: false, path: 'a/change.py', line: 9, url: 'https://github.com/acme/app/pull/501#r4', excerpt: 'Is the order guaranteed?', replies: 0, resolved: false, stance: 'disagree', note: 'Sorted two lines above.', confirmed_in: 'a/change.py:7' }];
    emit('data');
  });
  await p.waitForTimeout(600);
  const s = await p.evaluate(() => {
    const txt = id => (document.getElementById(id) || {}).innerText || '';
    return { sv: document.querySelector('.sugg .sv').textContent, tone: document.querySelector('.sugg').className, banner: document.querySelector('.sugg .asof').textContent, findings: txt('s-findings'), known: txt('s-known'),
      others: txt('s-others'), hint: (document.querySelector('.vhint') || {}).textContent || '', page: document.body.innerText };
  });
  ok('the suggestion reads "No blocking findings", in a neutral tone', s.sv === 'No blocking findings' && /t-muted/.test(s.tone) && /suggests: No blocking findings/.test(s.hint), s.sv + ' | ' + s.tone + ' | ' + s.hint);
  ok('nothing on the page says safe to approve', !/safe to approve/i.test(s.page));
  ok('the summary line says what was not covered', /1 claim not verifiable · 1 file not read/.test(s.banner), s.banner);
  ok('known risks are listed with the existing code that does the same', /Known risks/i.test(s.known) && /handlers\/cancel\.py:88/.test(s.known) && /Raised by jweber/.test(s.known), s.known);
  ok('findings left out are counted', /3 more findings were left out/.test(s.findings), s.findings.slice(0, 200));
  ok('a withdrawn finding shows why', /Withdrawn in the chat: The caller already checks expiry/.test(s.findings));
  ok('new positions have their labels, and a review summary is named', /Right, and existing code does the same/.test(s.others) && /Nothing about the code/.test(s.others) && /Review summary\./.test(s.others) && /\(a\/change\.py:7\)/.test(s.others), s.others.slice(0, 300));
  await p.locator('#s-first .g-toggle').click(); await p.waitForTimeout(200);
  const first = await p.evaluate(() => document.getElementById('s-first').innerText);
  ok('first read: who wrote it, what was read, the five answers', /separate agent that was given only the code/.test(first) && /2 read in full · 1 changed functions read · 1 not read: data\/table\.csv/.test(first) && /Old code reading new data: Nothing written\./.test(first) && /None\. Pure reordering/.test(first) && /Stated by the author/.test(first), first.slice(0, 400));
  ok('no page errors', !errs.length, errs.join(';'));
  await p.screenshot({ path: 'v11.png', fullPage: true });
  console.log(out.join('\n')); await b.close();
  process.exit(out.some(l => l.startsWith('FAIL')) ? 1 : 0);
})().catch(e => { console.log('CRASH', String(e.message).slice(0, 600)); process.exit(1); });
