// A review needs a summary only when it has no inline comments.
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const out = []; const ok = (n, c, x) => out.push((c ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : ''));
  const p = await b.newPage({ viewport: { width: 1280, height: 950 } }); const errs = []; p.on('pageerror', e => errs.push(String(e)));
  await p.goto('http://localhost:8765/index.html?case=full#pr-501');
  await p.waitForFunction(() => typeof App !== 'undefined' && typeof findOpen === 'function' && findOpen(501));
  const preview = async (event, inline) => {
    await p.evaluate(([ev, n]) => {
      const kept = Array.from({ length: n }, (_, i) => ({ id: 'k' + i, path: 'services/seat_change/handlers/change.py', line: 60 + i, text: 'Comment ' + i }));
      window.__done = null;
      openReviewPreview({ rec: findOpen(501), event: ev, summary: '', kept, general: [], dropped: 0, stale: false, onDone: r => { window.__done = r; } });
    }, [event, inline]);
    await p.waitForSelector('.dlg button:has-text("Post review")');
    return { disabled: await p.locator('.dlg button:has-text("Post review")').isDisabled(), text: await p.locator('.dlg').innerText() };
  };
  const back = () => p.locator('.dlg button:has-text("Back to editing")').click();

  let v = await preview('REQUEST_CHANGES', 0);
  ok('request changes with nothing in it cannot be posted', v.disabled && /needs a summary/.test(v.text)); await back();
  v = await preview('COMMENT', 0);
  ok('comment with nothing in it cannot be posted', v.disabled && /needs a summary/.test(v.text)); await back();
  v = await preview('COMMENT', 1);
  ok('comment with an inline comment needs no summary', !v.disabled && !/needs a summary/.test(v.text)); await back();
  v = await preview('APPROVE', 0);
  ok('approve needs no summary', !v.disabled && !/needs a summary/.test(v.text)); await back();
  v = await preview('REQUEST_CHANGES', 2);
  ok('request changes with inline comments needs no summary', !v.disabled && !/needs a summary/.test(v.text));
  await p.locator('.dlg button:has-text("Post review")').click();
  await p.waitForFunction(() => window.__done, null, { timeout: 8000 });
  const sub = await p.evaluate(() => window.__calls.filter(c => c.tool === 'pull_request_review_write' && c.input.method === 'submit_pending').map(c => c.input));
  ok('it is submitted as request changes without a body', sub.length === 1 && sub[0].event === 'REQUEST_CHANGES' && !('body' in sub[0]), JSON.stringify(sub));
  ok('no page errors', !errs.length, errs.join(';'));
  console.log(out.join('\n')); await b.close();
})();
