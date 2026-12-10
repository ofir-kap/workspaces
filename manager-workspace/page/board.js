// Your tab's board. Cards are the same note documents other tabs and the 1:1 prep use:
// Done is simply "ticked" (checkedAt), so ticking a tagged card elsewhere moves it to Done here and vice versa.
const Board = (() => {
  const COLS = [["todo", "To do"], ["doing", "Doing"], ["blocked", "Blocked"], ["done", "Done"]];
  const X = "×";
  let showArchive = false, openAdd = null, tagFor = null, pending = null, host = null, pid = null, refocus = false;

  const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const parseIso = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const dueLabel = s => dayLabel(parseIso(s));
  const colOf = n => n.checkedAt ? "done" : (n.col && n.col !== "done" ? n.col : "todo");
  const late = n => !n.checkedAt && n.due && parseIso(n.due) < today();
  const orderOf = n => n.order ?? n.createdAt ?? 0;
  function archived(n) {
    if (!n.checkedAt) return false;
    let count = 0;
    for (let d = new Date(n.checkedAt); d.setHours(0, 0, 0, 0), d < today(); d.setDate(d.getDate() + 1)) if (App.config.workDays.includes(d.getDay())) count++;
    return count > 3;
  }
  const stop = node => node.addEventListener("pointerdown", e => e.stopPropagation());

  function items() { return App.state.notes.items; }
  function cards() { return topsFor(pid); }
  function kids(id) { return items().filter(n => n.parentId === id).sort((a, b) => a.createdAt - b.createdAt); }

  function cardEl(n) {
    const card = el("article", "mb-card" + (late(n) ? " late" : "")); card.tabIndex = 0; card.dataset.id = n.id;
    card.setAttribute("aria-label", n.text);
    const prefix = parentPrefix(n, pid);
    if (prefix) card.append(el("div", "mb-pre", prefix));
    card.append(editableText(n.text, v => Notes.edit(n.id, v), { cls: "mb-t", mention: () => pid }));
    if (colOf(n) === "blocked" && n.reason) card.append(el("div", "mb-reason", "Blocked: " + n.reason));

    const list = n.parentId ? [] : kids(n.id);
    if (list.length || openAdd === n.id) {
      const cl = el("div", "mb-cl");
      for (const k of list) {
        const r = el("div", "mb-cli" + (k.checkedAt ? " done" : ""));
        const cb = el("input"); cb.type = "checkbox"; cb.checked = !!k.checkedAt; cb.setAttribute("aria-label", "Done"); stop(cb);
        cb.onchange = () => Notes.setChecked(k.id, cb.checked);
        const ct = editableText(k.text, v => Notes.edit(k.id, v), { cls: "mb-ct", mention: () => pid });
        const rm = el("button", "mb-rm", X); rm.type = "button"; rm.setAttribute("aria-label", "Remove item"); stop(rm);
        rm.onclick = () => Notes.remove(k.id);
        const body = el("span", "mb-cbody"); body.append(ct);
        for (const t of k.tags || []) body.append(el("span", "mb-chip person sm", "@" + (App.config.people.find(p => p.id === t)?.short || t)));
        r.append(cb, body, rm); cl.append(r);
      }
      if (openAdd === n.id) {
        const inp = el("input", "mb-cladd"); inp.id = "mbadd-" + n.id; inp.placeholder = "Add an item (@ to send it to someone)"; inp.setAttribute("aria-label", "New checklist item"); stop(inp);
        Mention.attach(inp, () => pid);
        inp.onkeydown = e => {
          if (e.key === "Enter") { e.preventDefault(); const v = inp.value.trim(); if (v) { inp.value = ""; Notes.add(pid, v, n.id); } }
          if (e.key === "Escape") { inp.blur(); }
        };
        inp.onblur = () => { setTimeout(() => { if (document.activeElement?.id !== inp.id) { openAdd = null; render(); } }, 120); };
        cl.append(inp);
      }
      card.append(cl);
    }

    const foot = el("div", "mb-foot");
    const dp = el("input", "mb-datepick"); dp.type = "date"; dp.value = n.due || ""; dp.tabIndex = -1; dp.setAttribute("aria-hidden", "true");
    dp.onchange = () => Notes.patch(n.id, { due: dp.value || null }, { label: "Due date changed" });
    if (n.checkedAt) foot.append(el("span", "mb-chip doneat", "✓ Done " + dayLabel(new Date(n.checkedAt))));
    else {
      const due = el("button", "mb-chip" + (late(n) ? " late" : n.due ? "" : " ghosty"), n.due ? (late(n) ? "Overdue · " : "Due ") + dueLabel(n.due) : "+ Due date");
      due.type = "button"; due.title = n.due ? "Change due date" : "Set due date"; stop(due);
      due.onclick = () => { try { dp.showPicker(); } catch (e) { dp.focus(); dp.click(); } };
      foot.append(due);
    }
    foot.append(dp);
    for (const id of noteLists(n).filter(x => x !== pid)) foot.append(el("span", "mb-chip person", "@" + (App.config.people.find(p => p.id === id)?.short || id)));
    if (list.length) foot.append(el("span", "mb-chip prog", `☑ ${list.filter(k => k.checkedAt).length}/${list.length}`));
    foot.append(el("span", "mb-sp"));
    const btn = (label, title, fn) => { const b = el("button", "mb-icon", label); b.type = "button"; b.title = title; b.setAttribute("aria-label", title); stop(b); b.onclick = fn; foot.append(b); };
    btn("@", "Tag people", () => { tagFor = tagFor === n.id ? null : n.id; render(); });
    btn("☰", "Add checklist item", () => { openAdd = n.id; render(); $("mbadd-" + n.id)?.focus(); });
    btn(X, noteLists(n).length > 1 ? "Delete card (also from the other people's tabs)" : "Delete card", () => Notes.remove(n.id));
    card.append(foot);
    if (tagFor === n.id) card.append(tagPicker(n, pid, () => { tagFor = null; render(); }));

    card.addEventListener("pointerdown", e => Drag.start(e, { node: card, n, onMove: dragMove, onDrop: dragDrop, onCancel: () => { clearMarks(); render(); } }));
    card.addEventListener("keydown", e => keyMove(e, n));
    return card;
  }

  function render() {
    if (!host || $("sec-me").hidden || Drag.active() || App.editingText) return;
    const prevInput = $("mbNewCard"), keep = prevInput && { value: prevInput.value, focused: document.activeElement === prevInput, pos: prevInput.selectionStart };
    const prevAdd = document.activeElement?.classList.contains("mb-cladd") ? document.activeElement : null, keepAdd = prevAdd && { id: prevAdd.id, value: prevAdd.value, pos: prevAdd.selectionStart };
    host.textContent = "";
    const all = cards();
    const board = el("div", "mb-board");
    for (const [key, label] of COLS) {
      const col = el("section", "mb-col " + key); col.dataset.col = key; col.setAttribute("aria-label", label);
      const list = all.filter(n => colOf(n) === key && !archived(n))
        .sort((a, b) => key === "done" ? b.checkedAt - a.checkedAt : orderOf(a) - orderOf(b));
      const h = el("div", "mb-colh"); h.append(el("h3", null, label), el("span", "n", String(list.length)));
      if (key === "done") h.append(el("span", "hint", "archives after 3 days"));
      col.append(h);
      for (const n of list) col.append(cardEl(n));
      if (!list.length && key !== "todo") col.append(el("div", "mb-empty", "Drop cards here"));
      if (key === "todo" && App.userCol) {
        const f = el("form", "mb-addcard"); f.autocomplete = "off";
        const i = el("input"); i.id = "mbNewCard"; i.placeholder = "+ Add a card (@ to tag)"; i.setAttribute("aria-label", "New card"); i.enterKeyHint = "done";
        Mention.attach(i, () => pid);
        f.append(i);
        f.onsubmit = e => { e.preventDefault(); const v = i.value.trim(); if (!v) return; i.value = ""; refocus = true; Notes.add(pid, v); };
        col.append(f);
      }
      board.append(col);
    }
    host.append(board);

    const arch = all.filter(archived).sort((a, b) => b.checkedAt - a.checkedAt);
    const a = el("section", "mb-archive");
    const tg = el("button"); tg.type = "button"; tg.setAttribute("aria-expanded", String(showArchive));
    tg.append(el("span", "mb-chev" + (showArchive ? " open" : ""), "›"), document.createTextNode(` Archive · ${arch.length}`));
    tg.onclick = () => { showArchive = !showArchive; render(); };
    a.append(tg);
    if (showArchive) {
      const ul = el("ul");
      for (const n of arch) {
        const li = el("li"); const t = el("span", "at"); linkify(t, n.text);
        const back = el("button", "btn sm", "Back to To do"); back.type = "button";
        back.onclick = () => Notes.batch("Card restored", async g => { await Notes.patch(n.id, { col: "todo", reason: null, order: Date.now() }, { g }); await Notes.setChecked(n.id, false, { g }); });
        li.append(t, el("span", "mb-chip doneat", "✓ " + dayLabel(new Date(n.checkedAt))), back); ul.append(li);
      }
      if (!arch.length) ul.append(el("li", null, "Nothing archived yet."));
      a.append(ul);
    }
    host.append(a);
    const input = $("mbNewCard");
    if (input && keep) { input.value = keep.value; if (keep.focused) { input.focus(); input.setSelectionRange(keep.pos, keep.pos); } }
    if (refocus && input) { refocus = false; input.focus(); }
    const add = keepAdd && $(keepAdd.id);
    if (add) { add.value = keepAdd.value; add.focus(); add.setSelectionRange(keepAdd.pos, keepAdd.pos); }
  }

  function orderBefore(col, beforeId, selfId) {
    const list = cards().filter(n => colOf(n) === col && !archived(n) && n.id !== selfId).sort((a, b) => orderOf(a) - orderOf(b));
    const i = beforeId ? list.findIndex(n => n.id === beforeId) : -1;
    if (i < 0) return (list.length ? orderOf(list[list.length - 1]) : Date.now()) + 1000;
    const prev = i > 0 ? orderOf(list[i - 1]) : orderOf(list[i]) - 2000;
    return (prev + orderOf(list[i])) / 2;
  }

  function moveTo(n, col, beforeId) {
    if (col === "blocked" && colOf(n) !== "blocked") { pending = { n, beforeId }; openBlock(n); return; }
    place(n, col, beforeId, null);
  }
  function place(n, col, beforeId, reason) {
    const from = colOf(n);
    const patch = { col, reason: col === "blocked" ? reason ?? n.reason ?? null : null };
    if (col !== "done") patch.order = orderBefore(col, beforeId, n.id);
    const label = from === col ? "Card reordered" : `Moved to ${COLS.find(c => c[0] === col)[1]}`;
    return Notes.batch(label, async g => {
      await Notes.patch(n.id, patch, { g });
      if (col === "done" && from !== "done") await Notes.setChecked(n.id, true, { g });
      if (col !== "done" && from === "done") await Notes.setChecked(n.id, false, { g });
    });
  }

  function openBlock(n) {
    $("mbBlockCard").textContent = n.text; $("mbBlockReason").value = ""; $("mbBlockOk").disabled = true;
    $("mbBlockDlg").hidden = false; $("mbBlockReason").focus();
  }
  function closeBlock() { pending = null; $("mbBlockDlg").hidden = true; render(); }

  function target(x, y, dragId) {
    const col = document.elementFromPoint(x, y)?.closest(".mb-col");
    if (!col) return null;
    const others = [...col.querySelectorAll(".mb-card")].filter(c => c.dataset.id !== dragId);
    const before = others.find(c => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
    return { col, before };
  }
  function clearMarks() { document.querySelectorAll(".mb-col.over").forEach(c => c.classList.remove("over")); document.querySelectorAll(".mb-slot").forEach(c => c.remove()); }
  function dragMove(e, d) {
    clearMarks();
    const t = target(e.clientX, e.clientY, d.n.id);
    if (t) { t.col.classList.add("over"); t.col.insertBefore(el("div", "mb-slot"), t.before || t.col.querySelector(".mb-addcard, .mb-empty") || null); }
  }
  function dragDrop(e, d) {
    const t = target(e.clientX, e.clientY, d.n.id);
    clearMarks();
    if (t && !(t.col.dataset.col === colOf(d.n) && t.col.dataset.col === "done")) moveTo(d.n, t.col.dataset.col, t.before?.dataset.id);
    render();
  }
  function keyMove(e, n) {
    if (!e.altKey || e.target !== e.currentTarget) return;
    const i = COLS.findIndex(([k]) => k === colOf(n));
    if (e.key === "ArrowRight" && i < COLS.length - 1) { e.preventDefault(); moveTo(n, COLS[i + 1][0]); }
    if (e.key === "ArrowLeft" && i > 0) { e.preventDefault(); moveTo(n, COLS[i - 1][0]); }
  }

  function init() {
    host = $("myboard");
    pid = App.config.people.find(p => p.self)?.id;
    App.listeners.push(render);
    $("mbBlockReason").oninput = () => { $("mbBlockOk").disabled = !$("mbBlockReason").value.trim(); };
    $("mbBlockForm").onsubmit = e => {
      e.preventDefault();
      const v = $("mbBlockReason").value.trim();
      if (!v || !pending) return;
      place(pending.n, "blocked", pending.beforeId, v);
      closeBlock();
    };
    $("mbBlockCancel").onclick = closeBlock;
    $("mbBlockDlg").onkeydown = e => { if (e.key === "Escape") closeBlock(); };
  }

  function onShow() {
    pid = App.config.people.find(p => p.self)?.id;
    if (tagFor && !cards().some(n => n.id === tagFor)) tagFor = null;
    render();
  }

  return { init, onShow };
})();
