const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const out = []; const ok = (n, c, x) => out.push((c ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : ''));
  const BASE = 'http://localhost:8765/index.html';
  const open = async (hash) => { const p = await b.newPage({ viewport: { width: 1280, height: 950 }, deviceScaleFactor: 1 }); p.errs = []; p.on('pageerror', e => p.errs.push(String(e))); await p.goto(BASE + '?case=full' + hash); await p.waitForFunction(() => typeof App !== 'undefined' && App.loadedOnce && !App.loading); await p.waitForTimeout(500); return p; };
  const toPreview = async (p, verdict) => { await p.locator('.vbar .seg button:has-text("' + verdict + '")').click(); if (verdict !== 'Approve') await p.locator('.vbar input[type=text]').fill('Please look at these.'); await p.locator('.vbar .btn.primary').click(); await p.waitForSelector('.dlg .dm'); };

  // 1. unknown author: pick once, then the DM is sent after the review posts
  let p = await open('#pr-501'); await toPreview(p, 'Approve');
  let dm = await p.locator('.dlg .dm').innerText();
  ok('unknown author shows picker, no send yet', /Who is dana-k on Slack/.test(dm) && !/Send this when/.test(dm), dm.replace(/\n/g, ' | ').slice(0, 160));
  await p.locator('.dlg .dm button:has-text("Search Slack")').click(); await p.waitForSelector('.dm-hit');
  ok('search asked Slack with the login', await p.evaluate(() => window.__slackQ[0].keywords[0] === 'dana-k' && window.__slackQ[0].response_format === 'concise'));
  ok('results parsed', (await p.locator('.dm-hit').allInnerTexts()).join(' / ') === 'Dana K · dana@example.com · Engineer / Dan Other · dan.other@example.com');
  await p.locator('.dm-hit').first().click(); await p.waitForTimeout(300);
  dm = await p.locator('.dlg .dm').innerText();
  ok('picked person shown with checkbox', /Slack DM to Dana K · dana@example.com/.test(dm) && /Send this when the review is posted/.test(dm) && await p.locator('.dm-on input').isChecked(), dm.replace(/\n/g, ' | ').slice(0, 200));
  await p.locator('.dlg button:has-text("Post review")').click(); await p.waitForSelector('.vbar.sent', { timeout: 6000 });
  let sent = await p.evaluate(() => window.__slackSent || []);
  ok('one DM to the picked user after posting', sent.length === 1 && sent[0].channel_id === 'U0DANA00001', JSON.stringify(sent));
  ok('fixed wording with link', sent[0] && sent[0].message.startsWith('✅ Approved [app#501](https://github.com/acme/app/pull/501)') && sent[0].message.includes(': feat: ABC-101 seat change'), sent[0] && sent[0].message);
  ok('posted bar says told', /Dana K was told on Slack/.test(await p.locator('.vbar').innerText()));
  ok('mapping remembered', await p.evaluate(() => { const d = window.__docs['config/slack']; return d && d.users['dana-k'].id === 'U0DANA00001' && d.users['dana-k'].confirmed === true; }));
  ok('recorded on the decision', await p.evaluate(() => new Promise(r => setTimeout(() => r(!!(window.__docs['decisions/501'].posted.slack && window.__docs['decisions/501'].posted.slack.ok)), 900))));
  ok('no page errors (1)', !p.errs.length, p.errs.join(';')); await p.close();

  // 2. an unconfirmed match is never written to
  p = await open('#pr-501'); await p.evaluate(() => { App.slack = { users: { 'dana-k': { id: 'U0GUESS0001', name: 'Dana Guess', email: 'dg@example.com', confirmed: false } } }; window.__slackSent = []; });
  await toPreview(p, 'Request changes');
  dm = await p.locator('.dlg .dm').innerText();
  ok('unconfirmed match asks first', /Is dana-k on GitHub the same person as Dana Guess/.test(dm) && !/Send this when/.test(dm));
  ok('request-changes wording', /Back to you, changes requested on app#501/.test(dm), dm.split('\n')[1]);
  await p.locator('.dlg button:has-text("Post review")').click(); await p.waitForSelector('.vbar.sent', { timeout: 6000 });
  ok('no DM without confirmation', await p.evaluate(() => window.__slackSent.length === 0) && !/Slack/.test(await p.locator('.vbar').innerText()));
  await p.close();

  // 3. confirm, DM fails, review still posted, manual resend works; unchecked box sends nothing
  p = await open('#pr-501'); await p.evaluate(() => { App.slack = { users: { 'dana-k': { id: 'U0GUESS0001', name: 'Dana Guess', email: 'dg@example.com', confirmed: false } } }; window.__slackSent = []; window.__slackFail = true; });
  await toPreview(p, 'Comment');
  await p.locator('.dlg .dm button:has-text("Yes, send to Dana Guess")').click(); await p.waitForTimeout(300);
  ok('confirm enables sending', await p.locator('.dm-on input').isChecked());
  await p.locator('.dlg button:has-text("Post review")').click(); await p.waitForSelector('.vbar.sent', { timeout: 6000 });
  let bar = await p.locator('.vbar').innerText();
  ok('failed DM: review still posted, bar explains', /Posted\./.test(bar) && /The Slack DM to Dana Guess was not sent/.test(bar) && /channel_not_found/.test(bar), bar.replace(/\n/g, ' | ').slice(0, 220));
  await p.evaluate(() => { window.__slackFail = false; });
  await p.locator('.vbar button:has-text("Send the DM now")').click(); await p.waitForTimeout(500);
  sent = await p.evaluate(() => window.__slackSent);
  ok('resend sends the same text once more', sent.length === 2 && sent[1].message === sent[0].message && /^💬 Commented on \[app#501\]/.test(sent[1].message) && /Dana Guess was told on Slack/.test(await p.locator('.vbar').innerText()), sent[1] && sent[1].message);
  await p.locator('.vbar button:has-text("Post another review")').click();
  await p.evaluate(() => { window.__slackSent = []; });
  await toPreview(p, 'Approve'); await p.locator('.dm-on input').uncheck();
  await p.locator('.dlg button:has-text("Post review")').click(); await p.waitForSelector('.vbar.sent', { timeout: 6000 });
  ok('unchecked: nothing sent', await p.evaluate(() => window.__slackSent.length === 0));
  ok('no page errors (3)', !p.errs.length, p.errs.join(';')); await p.close();
  console.log(out.join('\n')); await b.close();
})().catch(e => { console.log('CRASH', e.message.slice(0, 600)); process.exit(1); });
