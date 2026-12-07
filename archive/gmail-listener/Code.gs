/**
 * Review Desk doorbell. Watches GitHub notification emails and starts the reviewer task.
 * Plain pattern matching, no AI. GitHub stays the source of truth; a missed email only delays a review,
 * because the Review Desk page shows the PR anyway and can start the review itself.
 *
 * Script properties (Project Settings > Script properties):
 *   FIRE_URL    the reviewer task's Fire URL
 *   FIRE_TOKEN  the reviewer task's token
 *   DRY_RUN     "true" logs what it would start instead of starting it. Anything else, or missing, means live.
 *
 * Functions to run by hand:
 * A PR is followed from the moment your review is requested until it is merged or closed. While it is
 * followed, new commits refresh its review after a quiet spell, whether or not you have reviewed it yet.
 *
 *   replay    logs what the last 4 days of email would have started. Starts nothing, changes nothing.
 *   testFire  starts one harmless run, to prove the URL and token work.
 *   install   turns on the every-minute check.
 *   uninstall turns it off.
 */
const REPO = 'wenrixai/wenrix';
const ME = 'ofir-kap';
const QUIET_MINUTES = 10;   // wait this long after the last push before refreshing a review
const REPLAY_DAYS = 4;
const props = PropertiesService.getScriptProperties();

function replay() {
  const since = Date.now() - REPLAY_DAYS * 24 * 60 * 60 * 1000;
  const state = { seen: [], waiting: {} };
  const starts = [];
  process_(since, state, REPLAY_DAYS + 1, (text, when) => starts.push(when.toISOString().slice(0, 16) + '  ' + text));
  Object.keys(state.waiting).forEach(pr => { if (state.waiting[pr]) starts.push('(after ' + QUIET_MINUTES + ' quiet minutes)  kind=refresh pr=' + pr); });
  Logger.log('Replay of the last %s days: %s runs would have started.', REPLAY_DAYS, starts.length);
  starts.forEach(s => Logger.log(s));
  Logger.log('Still owed a review at the end: %s', Object.keys(state.waiting).join(', ') || 'none');
}

function testFire() {
  const res = fire_('kind=test source=apps-script');
  Logger.log('HTTP %s %s', res.code, res.body);
}

function install() {
  uninstall();
  // Learn which open PRs you were asked to review in the last two weeks, so a push to any of them refreshes its review.
  // Nothing is started for that history; live checking begins from now.
  const state = { seen: [], waiting: {} };
  process_(Date.now() - 14 * 24 * 60 * 60 * 1000, state, 15, () => {});
  Object.keys(state.waiting).forEach(pr => { state.waiting[pr] = 0; });
  props.setProperties({ LAST_TS: String(Date.now()), SEEN: '[]', WAITING: JSON.stringify(state.waiting) });
  ScriptApp.newTrigger('scan').timeBased().everyMinutes(1).create();
  Logger.log('Following PRs: %s', Object.keys(state.waiting).join(', ') || 'none');
  Logger.log('Installed. scan() runs every minute. DRY_RUN is %s.', props.getProperty('DRY_RUN') === 'true' ? 'ON (logging only)' : 'off (live)');
}

function uninstall() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
}

/** Runs every minute. */
function scan() {
  const since = Number(props.getProperty('LAST_TS') || Date.now());
  const state = { seen: JSON.parse(props.getProperty('SEEN') || '[]'), waiting: JSON.parse(props.getProperty('WAITING') || '{}') };
  const newest = process_(since, state, 1, start_);
  Object.keys(state.waiting).forEach(pr => {
    if (state.waiting[pr] && Date.now() - state.waiting[pr] > QUIET_MINUTES * 60 * 1000) { start_('kind=refresh pr=' + pr, new Date()); state.waiting[pr] = 0; }
  });
  props.setProperties({ LAST_TS: String(newest), SEEN: JSON.stringify(state.seen.slice(-400)), WAITING: JSON.stringify(state.waiting) });
}

/** Reads GitHub emails newer than `since`, updates `state`, and calls `start(text, date)` for each run to start. */
function process_(since, state, days, start) {
  let newest = since;
  const messages = [];
  for (let page = 0; page < 6; page++) {
    const threads = GmailApp.search('from:notifications@github.com "' + REPO + '" newer_than:' + days + 'd', page * 50, 50);
    threads.forEach(t => t.getMessages().forEach(m => { if (m.getDate().getTime() > since && state.seen.indexOf(m.getId()) < 0) messages.push(m); }));
    if (threads.length < 50) break;
  }
  messages.sort((a, b) => a.getDate() - b.getDate());
  messages.forEach(m => {
    const pr = (/\(PR #(\d+)\)/.exec(m.getSubject()) || [])[1];
    if (pr) {
      const body = m.getPlainBody().slice(0, 4000);
      const fromBot = /\[bot\]|-bot/.test(m.getFrom());
      if (body.indexOf('requested your review on: ' + REPO + '#' + pr) >= 0) { start('kind=review pr=' + pr, m.getDate()); state.waiting[pr] = 0; }
      else if (/^(Merged|Closed) #\d+/m.test(body)) { delete state.waiting[pr]; }
      else if (/pushed \d+ commits?\./.test(body) && pr in state.waiting) { state.waiting[pr] = m.getDate().getTime(); }
      else if (!fromBot && body.indexOf('@' + ME) >= 0) { start('kind=reply pr=' + pr, m.getDate()); }
    }
    state.seen.push(m.getId());
    newest = Math.max(newest, m.getDate().getTime());
  });
  return newest;
}

function start_(text, when) {
  if (props.getProperty('DRY_RUN') === 'true') { Logger.log('DRY RUN, would start: %s', text); return; }
  const res = fire_(text);
  Logger.log('Started %s -> HTTP %s', text, res.code);
}

function fire_(text) {
  const res = UrlFetchApp.fetch(props.getProperty('FIRE_URL'), {
    method: 'post',
    contentType: 'application/json',
    headers: {
      Authorization: 'Bearer ' + props.getProperty('FIRE_TOKEN'),
      'anthropic-beta': 'experimental-cc-routine-2026-04-01',
      'anthropic-version': '2023-06-01',
    },
    payload: JSON.stringify({ text: text }),
    muteHttpExceptions: true,
  });
  return { code: res.getResponseCode(), body: res.getContentText().slice(0, 300) };
}
