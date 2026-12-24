"use strict";
/* Posting to GitHub. Every post goes through a preview that shows exactly what will be sent.
   Writes are never retried automatically: after a failure the reader decides, with the facts in front of them. */
const reviewWrite = input => gh("pull_request_review_write", Object.assign({}, repoArgs(input.pullNumber), input, { pullNumber: prNum(input.pullNumber) }));
const EVENTS = { APPROVE: "Approve", COMMENT: "Comment", REQUEST_CHANGES: "Request changes" };
const AMBIGUOUS = ["server_unavailable", "upstream_error", "cancelled"];
/* GitHub asks for at least a second between requests that create content, and refuses a burst with "429 Too Many
   Requests". So the steps of a post are spaced out, and a step refused that way is tried again after a wait: a refused
   request was not carried out, so trying it again cannot post anything twice. */
const writeGap = () => App.cfg.writeGapMs == null ? 1000 : Number(App.cfg.writeGapMs);
const rateWaits = () => Array.isArray(App.cfg.rateWaits) ? App.cfg.rateWaits : [20, 60];
const RATE_COPY = "GitHub refused this step because too many requests were sent in a short time. The page waited and tried again, and it was refused again. Wait a minute, then ";
function pacer(onWait) {
  let last = 0;
  return async fn => {
    for (let attempt = 0; ; attempt++) {
      const gap = writeGap() - (Date.now() - last); if (last && gap > 0) await sleep(gap);
      try { const r = await fn(); last = Date.now(); return r; }
      catch (e) {
        last = Date.now();
        const waits = rateWaits();
        if (!isRateLimit(e) || attempt >= waits.length) throw e;
        for (let s = waits[attempt]; s > 0; s--) { onWait(s); await sleep(1000); }
        onWait(0);
      }
    }
  };
}
const pvBox = (head, body) => { const c = el("div", "pv"); c.append(el("div", "pv-h", head), el("div", "pv-b", body)); return c; };
const locOf = f => f.path + ":" + (f.start_line && f.start_line < f.line ? f.start_line + "-" : "") + f.line;

/* job: {rec, event, summary, kept: [{id, path, line, start_line, text}], general: [text], dropped, stale, onDone(result)}
   Findings about the PR as a whole have no line to attach to, so they go into the review body as a short list under the summary. */
function openReviewPreview(job) {
  const rec = job.rec, n = rec.n, label = EVENTS[job.event], kept = job.kept, general = job.general || [];
  const summary = [job.summary.trim(), general.map(t => "- " + t.replace(/\s*\n+\s*/g, " ")).join("\n")].filter(Boolean).join("\n\n");
  /* A review with nothing in it cannot be posted. Inline comments are enough on their own, for "Request changes" too. */
  const needsSummary = job.event !== "APPROVE" && !kept.length;
  const st = { phase: "check", i: 0, existing: false, createdByUs: false, failed: null, running: false, waiting: 0 };
  const dm = Slack.section(rec, job.event, kept.length + general.length);

  openModal("Preview review", (dlg, ctl) => {
    const h = el("div", "dlg-h"), b = el("div", "dlg-b"), f = el("div", "dlg-f"); dlg.append(h, b, f);
    function preview() {
      h.replaceChildren(el("h4", null, "This is exactly what will be posted"), el("p", null, prLabel(n) + " · as " + App.cfg.me + " · " + label + " · " + kept.length + (kept.length === 1 ? " inline comment" : " inline comments") + (general.length ? " · " + general.length + (general.length === 1 ? " point" : " points") + " in the summary" : "")));
      b.replaceChildren(pvBox("Review summary · " + label, summary || "(no summary)"));
      if (needsSummary && !summary) b.append(el("div", "notice warn", "This review has no inline comments, so it needs a summary. Add one before posting."));
      if (rec.hasPending) b.append(el("div", "notice warn", "You already have an unsent draft review on this PR. These comments will be added to it, and the whole draft, including what is already in it, will be submitted."));
      if (job.stale) b.append(el("div", "notice warn", "The review was prepared for an earlier commit. A comment on a line that has since moved out of the diff will be refused by GitHub."));
      for (const k of kept) b.append(pvBox(locOf(k), k.text));
      if (job.dropped) b.append(el("span", "asof", job.dropped + (job.dropped === 1 ? " finding is" : " findings are") + " dropped and will not be posted."));
      if (dm) b.append(dm.node);
      const post = btn("btn primary", "Post review", () => run());
      post.disabled = needsSummary && !summary;
      f.replaceChildren(btn("btn", "Back to editing", ctl.close), post); post.focus();
    }
    function progress() {
      h.replaceChildren(el("h4", null, st.failed ? "Posting stopped" : st.phase === "done" ? "Posted" : "Posting…"), el("p", null, prLabel(n) + " · " + label));
      const ul = el("ul", "steps");
      const row = (state, text) => { const li = el("li"); li.append(el("span", state, state === "ok" ? "✓" : state === "bad" ? "✕" : "·"), el("span", null, text)); ul.append(li); };
      const order = ["check", "create", "comments", "submit", "done"], at = order.indexOf(st.phase), bad = st.failed && st.failed.phase;
      row(at > 0 ? "ok" : bad === "check" ? "bad" : "wait", "Check for an unsent draft of yours");
      if (!st.existing) row(at > 1 ? "ok" : bad === "create" ? "bad" : "wait", "Create a private draft review");
      else row("ok", "Use your existing draft");
      kept.forEach((k, i) => row(at > 2 || (at === 2 && i < st.i) ? "ok" : bad === "comments" && i === st.i ? "bad" : "wait", "Comment on " + locOf(k)));
      row(at > 3 ? "ok" : bad === "submit" ? "bad" : "wait", "Submit as " + label);
      b.replaceChildren(ul);
      if (st.waiting) b.append(el("div", "notice warn", "GitHub asked the page to slow down. Continuing in " + st.waiting + " s. Nothing is lost, and nothing will be posted twice."));
      if (st.failed) {
        const e = st.failed.err, draft = st.existing || st.createdByUs;
        b.append(el("div", "notice warn", isRateLimit(e) ? RATE_COPY + "press Retry the rest." : errorCopy(e, App.cfg.connectors.github)));
        if (AMBIGUOUS.includes(e.code)) b.append(el("p", null, "GitHub did not confirm this step, so it may still have gone through. Check the draft on GitHub before retrying, or the comment could appear twice."));
        b.append(el("p", null, draft ? "A private, unsent draft review is on the PR with " + st.i + " of " + kept.length + " of these comments. Nobody else can see it, and nothing has been posted." : "Nothing was created on GitHub."));
        const retry = btn("btn primary", "Retry the rest", () => { st.failed = null; run(); });
        const discard = btn("btn", "Discard the draft", async () => {
          discard.disabled = true; retry.disabled = true;
          try { await reviewWrite({ method: "delete_pending", pullNumber: n }); ctl.locked = false; ctl.close(); toast("Draft discarded. Nothing was posted."); refreshOne(n); }
          catch (err) { discard.disabled = false; retry.disabled = false; toast("Couldn't discard the draft: " + errOf(err).message); }
        });
        discard.disabled = !st.createdByUs;
        if (draft && !st.createdByUs) b.append(el("span", "asof", "The draft existed before this page added to it, so this page will not discard it. You can discard it on GitHub."));
        ctl.locked = false;
        f.replaceChildren(extLink("btn", "Open the PR on GitHub ↗", rec.url), btn("btn", "Close", () => { ctl.close(); refreshOne(n); }), discard, retry);
        f.firstChild.style.textDecoration = "none";
      } else f.replaceChildren(el("span", "asof", "Keep this open until it finishes."));
    }
    const step = pacer(s => { st.waiting = s; progress(); });
    async function run() {
      if (st.running) return; st.running = true; ctl.locked = true; progress();
      /* The page's background reads stay off while this runs; one already under way is given a moment to finish. */
      App.posting++;
      try {
        for (let w = 0; App.loading && w < 24; w++) await sleep(250);
        if (st.phase === "check") {
          const reviews = asList(await step(() => prRead("get_reviews", n, { perPage: 100 })), "reviews");
          st.existing = reviews.some(r => isMe(loginOf(r.user)) && r.state === "PENDING");
          st.phase = st.existing ? "comments" : "create"; progress();
        }
        if (st.phase === "create") {
          await step(() => reviewWrite(Object.assign({ method: "create", pullNumber: n }, rec.sha ? { commitID: rec.sha } : {})));
          st.createdByUs = true; st.phase = "comments"; progress();
        }
        if (st.phase === "comments") {
          for (; st.i < kept.length; st.i++) {
            const k = kept[st.i], input = Object.assign({ pullNumber: prNum(n), path: k.path, body: k.text, subjectType: "LINE", line: k.line, side: "RIGHT" }, repoArgs(n));
            if (k.start_line && k.start_line < k.line) { input.startLine = k.start_line; input.startSide = "RIGHT"; }
            await step(() => gh("add_comment_to_pending_review", input)); progress();
          }
          st.phase = "submit"; progress();
        }
        if (st.phase === "submit") {
          await step(() => reviewWrite(Object.assign({ method: "submit_pending", pullNumber: n, event: job.event }, summary ? { body: summary } : {})));
          st.phase = "done";
        }
      } catch (e) { st.failed = { phase: st.phase, err: errOf(e) }; }
      finally { App.posting--; st.waiting = 0; }
      st.running = false;
      if (st.failed) { progress(); return; }
      /* The card moves to its new column now; GitHub is read again behind it (see expectReview). */
      expectReview(n, job.event, new Date().toISOString());
      /* The review is on GitHub. Telling the author on Slack comes after, and cannot fail the review. */
      const tell = dm && dm.get(); let slack = null;
      if (tell) { h.replaceChildren(el("h4", null, "Posted"), el("p", null, "Telling " + tell.person.name + " on Slack…")); slack = await Slack.send(tell.person, tell.text); }
      ctl.locked = false; ctl.close();
      job.onDone({ event: job.event, at: new Date().toISOString(), head_sha: rec.sha, comments: kept.length + general.length, review_url: rec.url, slack });
    }
    preview();
  });
}

/* job: {rec, reply, text, resolve, onDone()} */
function openReplyPreview(job) {
  const rec = job.rec, r = job.reply, n = rec.n, conv = r.kind === "conversation";
  const st = { sent: false, running: false };
  openModal("Preview reply", (dlg, ctl) => {
    const h = el("div", "dlg-h"), b = el("div", "dlg-b"), f = el("div", "dlg-f"); dlg.append(h, b, f);
    h.append(el("h4", null, "This is exactly what will be posted"), el("p", null, prLabel(n) + " · as " + App.cfg.me + " · " + (conv ? "PR conversation" : "review thread")));
    b.append(el("span", "asof", "Answering " + r.from + ": “" + cut(r.excerpt, 110) + "”"));
    b.append(pvBox(conv ? "Comment in the PR conversation" : "Reply in the thread on " + r.path + (r.line ? ":" + r.line : ""), job.text));
    if (job.resolve) b.append(el("span", "asof", "The thread will also be marked resolved."));
    const note = el("div", "notice warn"); note.hidden = true; b.append(note);
    const step = pacer(s => { note.hidden = !s; note.textContent = s ? "GitHub asked the page to slow down. Continuing in " + s + " s. Nothing will be posted twice." : ""; });
    const post = btn("btn primary", job.resolve ? "Post and resolve" : "Post reply", async () => {
      if (st.running) return; st.running = true; ctl.locked = true; post.disabled = true; back.disabled = true; note.hidden = true;
      App.posting++;
      try {
        if (!st.sent) {
          if (conv) await step(() => gh("add_issue_comment", Object.assign({ issue_number: prNum(n), body: job.text }, repoArgs(n))));
          else await step(() => gh("add_reply_to_pull_request_comment", Object.assign({ pullNumber: prNum(n), commentId: r.rootId || r.commentId, body: job.text }, repoArgs(n))));
          st.sent = true;
        }
        if (job.resolve && r.threadId) await step(() => reviewWrite({ method: "resolve_thread", pullNumber: n, threadId: r.threadId }));
        App.posting--;
        ctl.locked = false; ctl.close(); job.onDone({ resolved: !!job.resolve });
      } catch (e) {
        App.posting--;
        const err = errOf(e); st.running = false; ctl.locked = false; back.disabled = false;
        if (st.sent) { ctl.close(); job.onDone({ resolved: false }); toast("Reply posted, but the thread was not resolved: " + cut(err.message, 100)); return; }
        note.hidden = false; note.textContent = (isRateLimit(err) ? RATE_COPY + "try again." : errorCopy(err, App.cfg.connectors.github)) + (AMBIGUOUS.includes(err.code) ? " GitHub did not confirm, so the reply may still have been posted. Check the PR before trying again." : " Nothing was posted.");
        post.disabled = false; post.textContent = "Try again";
      }
    });
    const back = btn("btn", "Back to editing", ctl.close);
    f.append(back, post); post.focus();
  });
}
