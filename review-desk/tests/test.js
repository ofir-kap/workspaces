const { chromium } = require('playwright');
const BASE = 'http://localhost:8765/index.html';
const out = [], errs = [];
const ok = (name, cond, extra) => out.push((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : ''));
(async () => {
  const b = await chromium.launch();
  async function page(w, h, scheme, q, hash) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: 1 });
    const p = await ctx.newPage();
    p.on('console', m => { if (m.type() === 'error') errs.push(q + ': ' + m.text()); });
    p.on('pageerror', e => errs.push(q + ' pageerror: ' + e.message));
    await p.goto(BASE + '?case=' + q + (hash || ''));
    await p.waitForFunction(() => typeof App !== "undefined" && App.loadedOnce && !App.loading, null, { timeout: 15000 });
    await p.waitForTimeout(500);
    return p;
  }
  const overflow = p => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  const calls = (p, tool, method) => p.evaluate(([t, m]) => window.__calls.filter(c => c.tool === t && (!m || c.input.method === m)).map(c => c.input), [tool, method]);

  // 1. board, full
  let p = await page(1280, 1000, 'light', 'full');
  const cols = await p.evaluate(() => [...document.querySelectorAll('.col')].map(c => [c.id, c.querySelectorAll('.card').length]));
  ok('board columns', JSON.stringify(cols) === JSON.stringify([['col-you', 7], ['col-author', 1], ['col-approved', 1]]), JSON.stringify(cols));
  ok('stack grouped', await p.locator('.stackgrp .card').count() === 2);
  ok('reply-needed cards', await p.locator('.card .pill:text-is("Reply needed")').count() === 2, String(await p.locator('.card .pill:text-is("Reply needed")').count()));
  ok('area tags', (await p.locator('.t-area').allTextContents()).join(',').includes('Exchange') , (await p.locator('.t-area').allTextContents()).join(','));
  ok('partial card flagged', await p.locator('.card.err').count() === 1);
  ok('no overflow 1280', await overflow(p) <= 0);
  await p.screenshot({ path: 'board-1280-light.png' });
  // run now on 504
  await p.locator('.card[data-n="504"] button:has-text("Run now")').click(); await p.waitForTimeout(400);
  const fired = await calls(p, 'fire_trigger');
  ok('run now fires', fired.length === 1 && fired[0].text === 'kind=review pr=504 force=1' && fired[0].trigger_id === 'trig_test', JSON.stringify(fired));
  ok('last_started stored', await p.evaluate(() => !!(window.__docs['prs/504'] && window.__docs['prs/504'].last_started)));
  // ack
  await p.locator('button:has-text("Ack")').click(); await p.waitForTimeout(400);
  ok('ack stored + moved', await p.evaluate(() => window.__docs['prs/490'].acked === true) && await p.locator('#col-approved .card').count() === 0);
  await p.close();

  // 2. PR page 501: review, decisions, post success
  p = await page(1280, 1000, 'light', 'full', '#pr-501');
  ok('findings rendered', await p.locator('.finding').count() === 4);
  ok('duplicate dropped by default', await p.locator('.finding.dropped').count() === 1);
  ok('checked list', await p.locator('.checked li').count() === 2);
  ok('preview disabled until verdict', await p.locator('.vbar .btn.primary').isDisabled());
  await p.screenshot({ path: 'pr-1280-light.png', fullPage: true });
  await p.locator('#f-501-f2 button:has-text("Drop")').click();
  await p.locator('#f-501-f1 button:has-text("Edit")').click();
  await p.locator('#edit-501-f1').fill('Edited: expired offers are skipped, so the answer is offer_not_found. Intended?');
  // data event while editing must not wipe the textarea
  await p.evaluate(() => emit('data')); await p.waitForTimeout(300);
  ok('typing survives a data event', await p.locator('#edit-501-f1').inputValue().then(v => v.startsWith('Edited:')));
  await p.locator('#f-501-f1 button:has-text("Done")').click();
  await p.waitForTimeout(1000);
  ok('decisions saved', await p.evaluate(() => { const d = window.__docs['decisions/501']; return d && d.findings.f2.state === 'drop' && /^Edited/.test(d.findings.f1.text); }));
  await p.locator('.vbar .seg button:has-text("Approve")').click();
  ok('suggestion chip appears', await p.locator('.vbar .chip').isVisible());
  await p.locator('.vbar .chip').click();
  await p.locator('.vbar .btn.primary').click();
  const pv = await p.locator('.dlg').innerText();
  ok('preview shows body with general point', pv.includes('Approved with small comments.') && pv.includes('- The description says nothing is written') && pv.includes('1 inline comment') && pv.includes('1 point in the summary'), pv.slice(0, 200).replace(/\n/g, ' | '));
  await p.screenshot({ path: 'preview-1280.png' });
  await p.locator('.dlg button:has-text("Post review")').click();
  await p.waitForSelector('.vbar.sent', { timeout: 5000 });
  const cre = await calls(p, 'pull_request_review_write', 'create'), add = await calls(p, 'add_comment_to_pending_review'), sub = await calls(p, 'pull_request_review_write', 'submit_pending');
  ok('post: create, 1 comment, submit', cre.length === 1 && cre[0].commitID === 's501' && add.length === 1 && add[0].line === 42 && add[0].side === 'RIGHT' && add[0].subjectType === 'LINE' && /^Edited/.test(add[0].body) && sub.length === 1 && sub[0].event === 'APPROVE' && sub[0].body.includes('- The description'), JSON.stringify([cre, add.map(a => [a.path, a.line]), sub]));
  ok('posted recorded', await p.evaluate(() => window.__docs['decisions/501'].posted.event === 'APPROVE' && window.__docs['decisions/501'].posted.comments === 2));
  await p.goto(BASE + '?case=full#queue').catch(() => {});
  await p.close();

  // 3. failed post halfway, then retry; and discard
  p = await page(1280, 1000, 'dark', 'full', '#pr-501');
  await p.locator('.vbar .seg button:has-text("Comment")').click();
  await p.evaluate(() => { window.__fail = { tool: 'add_comment_to_pending_review', nth: 2 }; });
  await p.locator('.vbar .btn.primary').click(); await p.locator('.dlg button:has-text("Post review")').click();
  await p.waitForSelector('.dlg button:has-text("Retry the rest")');
  const ft = await p.locator('.dlg').innerText();
  ok('failure panel explains', ft.includes('Posting stopped') && ft.includes('1 of 2 of these comments') && ft.includes('Nobody else can see it'), ft.replace(/\n/g, ' | ').slice(0, 300));
  ok('no submit after failure', (await calls(p, 'pull_request_review_write', 'submit_pending')).length === 0);
  await p.screenshot({ path: 'failed-post-dark.png' });
  await p.locator('.dlg button:has-text("Retry the rest")').click();
  await p.waitForSelector('.vbar.sent', { timeout: 5000 });
  const add2 = await calls(p, 'add_comment_to_pending_review');
  ok('retry continues, no duplicate', add2.length === 3 && (await calls(p, 'pull_request_review_write', 'create')).length === 1 && (await calls(p, 'pull_request_review_write', 'submit_pending')).length === 1, 'adds=' + add2.length);
  await p.close();
  p = await page(1280, 1000, 'light', 'full', '#pr-501');
  await p.locator('.vbar .seg button:has-text("Request changes")').click();
  await p.locator('.vbar .btn.primary').click();
  ok('request changes needs summary', await p.locator('.dlg button:has-text("Post review")').isDisabled() === false, 'body has the general point so it is allowed');
  await p.evaluate(() => { window.__fail = { tool: 'pull_request_review_write', method: 'submit_pending', nth: 1, code: 'server_unavailable', message: 'timeout' }; });
  await p.locator('.dlg button:has-text("Post review")').click();
  await p.waitForSelector('.dlg button:has-text("Discard the draft")');
  ok('ambiguous failure warns', (await p.locator('.dlg').innerText()).includes('may still have gone through'));
  await p.locator('.dlg button:has-text("Discard the draft")').click(); await p.waitForTimeout(500);
  ok('discard deletes draft', (await calls(p, 'pull_request_review_write', 'delete_pending')).length === 1 && await p.locator('#modal').isHidden());
  await p.close();

  // 4. reply flow on 507 (thread) and 508 (conversation)
  p = await page(1280, 1000, 'light', 'full', '#pr-507');
  ok('draft prefilled', (await p.locator('textarea.f-edit').inputValue()).startsWith('Fine for now.'));
  await p.screenshot({ path: 'reply-1280.png', fullPage: true });
  await p.locator('button:has-text("Send and resolve")').click();
  ok('reply preview', (await p.locator('.dlg').innerText()).includes('Reply in the thread on services/void/window.py:44'));
  await p.locator('.dlg button:has-text("Post and resolve")').click(); await p.waitForSelector('#modal', { state: 'hidden', timeout: 6000 });   // the reply and the resolve are a second apart
  const rep = await calls(p, 'add_reply_to_pull_request_comment'), res = await calls(p, 'pull_request_review_write', 'resolve_thread');
  ok('reply posted to thread root + resolved', rep.length === 1 && rep[0].commentId === 9001 && res.length === 1 && res[0].threadId === 'PRRT_x1', JSON.stringify(rep));
  await p.close();
  p = await page(1280, 1000, 'light', 'full', '#pr-508');
  await p.locator('textarea.f-edit').fill('Yes, include it.');
  await p.locator('button:has-text("Send reply")').click(); await p.locator('.dlg button:has-text("Post reply")').click(); await p.waitForTimeout(800);
  const ic = await calls(p, 'add_issue_comment');
  ok('conversation reply', ic.length === 1 && ic[0].issue_number === 508 && ic[0].body === 'Yes, include it.');
  await p.goto(BASE + '?case=full#queue'); await p.waitForFunction(() => typeof App !== "undefined" && App.loadedOnce && !App.loading); await p.waitForTimeout(400);
  await p.close();

  // 5. PR without review, stale review
  p = await page(1280, 1000, 'light', 'full', '#pr-502');
  ok('no-review page shows run state + facts', await p.locator('.facts').count() === 1 && (await p.locator('.r-state').innerText()).includes('Review in progress'));
  await p.close();
  p = await page(1280, 1000, 'light', 'full', '#pr-503');
  ok('stale review flagged + since last', (await p.locator('.prmain').innerText()).includes('prepared for commit') && await p.locator('.mine').count() === 2);
  await p.screenshot({ path: 'stale-1280.png', fullPage: true });
  await p.close();

  // 6. empty and denied
  p = await page(1280, 800, 'light', 'empty');
  ok('empty board', (await p.locator('#col-you .empty').innerText()).includes('Nothing is waiting for you'));
  await p.screenshot({ path: 'empty-1280.png' }); await p.close();
  p = await page(1280, 800, 'light', 'denied');
  ok('denied banner', (await p.locator('.banner').first().innerText()).includes('Reconnect GitHub'));
  await p.close();

  // 7. phone
  for (const scheme of ['light', 'dark']) {
    p = await page(390, 844, scheme, 'full');
    ok('no overflow 390 board ' + scheme, await overflow(p) <= 0, String(await overflow(p)));
    await p.screenshot({ path: 'board-390-' + scheme + '.png' });
    await p.goto(BASE + '?case=full#pr-501'); await p.waitForTimeout(600);
    ok('no overflow 390 pr ' + scheme, await overflow(p) <= 0, String(await overflow(p)));
    await p.screenshot({ path: 'pr-390-' + scheme + '.png' });
    await p.close();
  }
  p = await page(1280, 1000, 'dark', 'full'); await p.screenshot({ path: 'board-1280-dark.png' }); await p.close();
  await b.close();
  console.log(out.join('\n')); console.log('console errors:', errs.length ? '\n' + errs.join('\n') : 'none');
})().catch(e => { console.log(out.join('\n')); console.log('errors so far:', errs.join('\n')); console.error('TEST CRASH', e.message); process.exit(1); });
