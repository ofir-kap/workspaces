const Docs = (() => {
  const SECDOC = "docsections";
  let docs = [], secData = null, query = "", dupeFor = null, inited = false;
  const fetching = new Set();
  const visible = () => !$("sec-docs").hidden;
  const sections = () => secData?.sections || [];
  const lookup = id => id === SECDOC ? secData : docs.find(d => d.id === id);

  const TYPES = [
    { k: "conf", test: u => /atlassian\.net\/wiki\//.test(u), label: "C", color: "var(--i-conf)", name: "Confluence" },
    { k: "jira", test: u => /atlassian\.net\/browse\//.test(u), label: "J", color: "var(--i-jira)", name: "Jira" },
    { k: "doc", test: u => /docs\.google\.com\/document/.test(u), label: "D", color: "var(--i-doc)", name: "Google Doc" },
    { k: "sheet", test: u => /docs\.google\.com\/spreadsheets/.test(u), label: "S", color: "var(--i-sheet)", name: "Google Sheet" },
    { k: "slide", test: u => /docs\.google\.com\/presentation/.test(u), label: "P", color: "var(--i-slide)", name: "Google Slides" },
    { k: "gh", test: u => /github\.com\//.test(u), label: "GH", color: "var(--i-gh)", name: "GitHub" },
    { k: "slack", test: u => /slack\.com\//.test(u), label: "#", color: "var(--i-slack)", name: "Slack" },
    { k: "dd", test: u => /datadoghq\.(com|eu)\//.test(u), label: "DD", color: "var(--i-dd)", name: "Datadog" },
    { k: "link", test: () => true, label: "↗", color: "var(--i-link)", name: "Link" },
  ];
  const typeOf = u => TYPES.find(t => t.test(u));
  const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return u; } };
  // Query parameters can identify the page (e.g. ?shareId=, ?pageId=), so only sharing/tracking noise is ignored.
  const NOISE = /^(utm_.*|usp|ouid|rtpof|sd|fbclid|gclid)$/i;
  function urlKey(u) {
    try {
      const x = new URL(u);
      const q = [...x.searchParams].filter(([k]) => !NOISE.test(k)).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&");
      return x.host.toLowerCase().replace(/^www\./, "") + x.pathname.replace(/\/+$/, "") + (q ? "?" + q : "");
    } catch (e) { return u.replace(/#.*$/, "").replace(/\/+$/, ""); }
  }
  const sameUrl = (a, b) => urlKey(a) === urlKey(b);

  function titleFromUrl(u) {
    let m;
    if ((m = u.match(/\/wiki\/spaces\/[^/]+\/pages\/\d+\/([^/?#]+)/))) return decodeURIComponent(m[1].replace(/\+/g, " "));
    if ((m = u.match(/\/browse\/([A-Z][A-Z0-9]+-\d+)/))) return m[1];
    if ((m = u.match(/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/))) return `${m[1]} PR #${m[2]}`;
    if ((m = u.match(/github\.com\/[^/]+\/([^/?#]+)/))) return m[1];
    const t = typeOf(u);
    if (["doc", "sheet", "slide", "slack", "dd"].includes(t.k)) return t.name;
    try { const p = new URL(u); const last = p.pathname.split("/").filter(Boolean).pop(); return last ? decodeURIComponent(last).replace(/[-_+]/g, " ") : p.hostname; } catch (e) { return u; }
  }

  async function realTitle(u) {
    let m;
    if ((m = u.match(/\/wiki\/.*\/pages\/(\d+)/))) {
      const res = await call(App.config.connectors.jira, "searchConfluenceUsingCql", { cloudId: App.config.jiraSite, cql: `id = ${m[1]}`, limit: 1 });
      return res?.results?.[0]?.title || res?.results?.[0]?.content?.title || null;
    }
    if ((m = u.match(/docs\.google\.com\/(?:document|spreadsheets|presentation)\/d\/([^/?#]+)/))) {
      const res = await call(App.config.connectors.drive, "get_metadata", { file_id: m[1] });
      return res?.name || null;
    }
    return null;
  }
  const canFetch = u => /\/wiki\/.*\/pages\/\d+/.test(u) || /docs\.google\.com\/(document|spreadsheets|presentation)\/d\//.test(u);

  function act(label, fn) {
    const g = newGroup(label, lookup);
    return Promise.resolve(fn(g)).then(() => finish(g)).catch(e => showErr(e));
  }
  function showErr(e) { const n = $("dcErr"); n.hidden = !e; n.textContent = e ? "That change didn't save. Check your connection and try again." : ""; }
  function saveSections(g, list) {
    remember(g, SECDOC);
    const rev = newRev(); g.revs.set(SECDOC, rev);
    return App.userCol.doc(SECDOC).set({ sections: list, rev });
  }

  let collapsed = {};
  try { collapsed = JSON.parse(localStorage.getItem("dfp-docs-collapsed") || "{}"); } catch (e) {}
  const toggle = id => { collapsed[id] = !collapsed[id]; try { localStorage.setItem("dfp-docs-collapsed", JSON.stringify(collapsed)); } catch (e) {} render(); };

  function editTitle(node, d) {
    node.removeAttribute("href");
    node.textContent = d.title;
    try { node.contentEditable = "plaintext-only"; } catch (e) { node.contentEditable = "true"; }
    App.editingText = true; node.focus();
    const r = document.createRange(); r.selectNodeContents(node); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    node.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); node.blur(); } if (e.key === "Escape") { node.textContent = d.title; node.blur(); } };
    node.onblur = () => {
      App.editingText = false; node.contentEditable = "false";
      const v = node.textContent.replace(/\s+/g, " ").trim();
      if (v && v !== d.title) act("Renamed", g => write(g, d.id, { title: v })); else render();
    };
  }

  function rowEl(d) {
    const li = el("li", "dc-row"); li.dataset.id = d.id;
    const h = el("span", "dc-handle", "⋮⋮"); h.title = "Drag to move"; h.setAttribute("aria-hidden", "true");
    h.addEventListener("pointerdown", e => Drag.start(e, { node: li, d, onMove: dragMove, onDrop: dragDrop, onCancel: () => { clearMarks(); render(); } }));
    const t = typeOf(d.url), ico = el("span", "dc-ico", t.label); ico.style.background = t.color; ico.title = t.name;
    const main = el("div", "dc-main"), line = el("div", "dc-line");
    const a = el("a", "dc-title", d.title); a.href = d.url; a.target = "_blank"; a.rel = "noopener";
    line.append(a);
    if (fetching.has(d.id)) line.append(el("span", "dc-fetch", "fetching title…"));
    line.append(el("span", "dc-host", hostOf(d.url)));
    main.append(line);
    const note = editableText(d.note || "", v => act(d.note ? "Note edited" : "Note added", g => write(g, d.id, { note: v })), { cls: "dc-note" });
    note.hidden = !d.note;
    main.append(note);
    const acts = el("div", "dc-acts");
    const btn = (text, title, fn, cls = "") => { const b = el("button", "dc-ib " + cls, text); b.type = "button"; b.title = title; b.setAttribute("aria-label", title); b.onclick = fn; acts.append(b); };
    if (!d.note) btn("+ note", "Add a note", () => { note.hidden = false; note.click(); }, "hov txt");
    btn(d.pinned ? "★" : "☆", d.pinned ? "Unpin" : "Pin to top", () => act(d.pinned ? "Unpinned" : "Pinned", g => write(g, d.id, { pinned: !d.pinned })), "star" + (d.pinned ? " on" : ""));
    btn("✎", "Rename", () => editTitle(a, d), "hov");
    btn("×", "Delete", () => act("Link deleted", g => { remember(g, d.id); g.revs.set(d.id, null); return App.userCol.doc(d.id).delete(); }), "hov");
    li.append(h, ico, main, acts);
    return li;
  }

  function matches(d) {
    if (!query) return true;
    const q = query.toLowerCase();
    return [d.title, d.note, d.url].some(s => (s || "").toLowerCase().includes(q));
  }

  function groupEl({ key, name, kind, list }) {
    const open = !collapsed[key] || !!query;
    const g = el("section", "dc-group" + (open ? "" : " collapsed"));
    g.dataset.sec = kind === "pinned" ? "" : kind === "default" ? "none" : key;
    if (kind !== "bare") {
      const gh = el("div", "dc-gh" + (kind === "pinned" ? " pinned" : ""));
      const chev = el("button", "dc-chev" + (open ? "" : " closed"), "▾"); chev.type = "button";
      chev.setAttribute("aria-expanded", String(open)); chev.setAttribute("aria-label", (open ? "Collapse " : "Expand ") + name);
      chev.onclick = () => toggle(key);
      gh.append(chev);
      if (kind === "section") {
        gh.append(editableText(name, v => act("Section renamed", g2 => saveSections(g2, sections().map(s => s.id === key ? { ...s, name: v } : s))), { cls: "dc-sname" }));
      } else gh.append(el("h3", null, kind === "pinned" ? "★ Pinned" : name));
      gh.append(el("span", "n", String(list.length)), el("span", "sp"));
      if (kind === "section" && !docs.some(d => d.sec === key)) {
        const rm = el("button", "dc-ib", "×"); rm.type = "button"; rm.title = "Delete empty section"; rm.setAttribute("aria-label", "Delete section " + name);
        rm.onclick = () => act("Section deleted", g2 => saveSections(g2, sections().filter(s => s.id !== key)));
        gh.append(rm);
      }
      g.append(gh);
    }
    if (open) {
      const ul = el("ul", "dc-rows");
      for (const d of list) ul.append(rowEl(d));
      if (!list.length) ul.append(el("li", "dc-empty", query ? "No matches here." : kind === "section" ? "Drag links here, or pick this section when adding." : "Paste a link above to add it."));
      g.append(ul);
    }
    return g;
  }

  const sorted = list => list.slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  function render() {
    if (!inited || !visible() || Drag.active() || App.editingText) return;
    const sel = $("dcSec"), prev = sel.value;
    sel.textContent = "";
    const none = el("option", null, "No section"); none.value = ""; sel.append(none);
    for (const s of sections()) { const o = el("option", null, s.name); o.value = s.id; sel.append(o); }
    sel.value = sections().some(s => s.id === prev) ? prev : "";
    sel.hidden = !sections().length;
    const host = $("dcList"); host.textContent = "";
    if (!App.userCol) { host.append(el("div", "dc-none", "Docs need you signed in to claude.ai. They aren't available in this view.")); return; }
    const pinned = sorted(docs.filter(d => d.pinned && matches(d)));
    if (pinned.length) host.append(groupEl({ key: "_pinned", name: "Pinned", kind: "pinned", list: pinned }));
    const known = new Set(sections().map(s => s.id));
    const loose = sorted(docs.filter(d => !d.pinned && (!d.sec || !known.has(d.sec)) && matches(d)));
    if (loose.length || !query) host.append(groupEl({ key: "_default", name: "Default", kind: sections().length ? "default" : "bare", list: loose }));
    for (const s of sections()) {
      const list = sorted(docs.filter(d => d.sec === s.id && !d.pinned && matches(d)));
      if (query && !list.length) continue;
      host.append(groupEl({ key: s.id, name: s.name, kind: "section", list }));
    }
    if (query && !host.childElementCount) host.append(el("div", "dc-none", `No links match "${query}".`));
  }

  async function add(raw) {
    let url = raw.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    const existing = docs.find(d => sameUrl(d.url, url));
    if (existing && dupeFor !== url) {
      dupeFor = url;
      const box = $("dcDupe"); box.textContent = "";
      const where = existing.pinned ? "Pinned" : sections().find(s => s.id === existing.sec)?.name || "Default";
      box.append(el("span", null, `Already saved in ${where}: "${existing.title}". Press Enter again to add it anyway.`));
      const go = el("button", "btn sm", "Show it"); go.type = "button";
      go.onclick = () => { $("dcQ").value = existing.title; query = existing.title; box.hidden = true; dupeFor = null; render(); };
      box.append(go); box.hidden = false;
      return;
    }
    dupeFor = null; $("dcDupe").hidden = true;
    const sec = $("dcSec").value || null;
    $("dcUrl").value = ""; $("dcSec").value = "";
    const ref = App.userCol.doc(), title = titleFromUrl(url);
    if (canFetch(url)) fetching.add(ref.id);
    await act("Link added", g => {
      remember(g, ref.id);
      const rev = newRev(); g.revs.set(ref.id, rev);
      return ref.set({ kind: "doc", url, title, note: "", pinned: false, sec, order: -Date.now(), createdAt: Date.now(), rev });
    });
    if (!fetching.has(ref.id)) return;
    try {
      const real = await realTitle(url);
      const cur = docs.find(d => d.id === ref.id);
      if (real && cur && cur.title === title) await App.userCol.doc(ref.id).update({ title: real });
    } catch (e) {}
    fetching.delete(ref.id); render();
  }

  function target(x, y, id) {
    const g = document.elementFromPoint(x, y)?.closest(".dc-group");
    if (!g || !g.dataset.sec) return null;
    const rows = [...g.querySelectorAll(".dc-row")].filter(r => r.dataset.id !== id);
    const before = rows.find(r => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; });
    return { g, before };
  }
  function clearMarks() { document.querySelectorAll(".dc-slot").forEach(n => n.remove()); document.querySelectorAll(".dc-group.over").forEach(n => n.classList.remove("over")); }
  function dragMove(e, d) {
    clearMarks();
    const t = target(e.clientX, e.clientY, d.d.id);
    if (t) { t.g.classList.add("over"); t.g.querySelector(".dc-rows")?.insertBefore(el("li", "dc-slot"), t.before || null); }
  }
  function dragDrop(e, d) {
    const t = target(e.clientX, e.clientY, d.d.id);
    clearMarks();
    if (!t) return render();
    const sec = t.g.dataset.sec === "none" ? null : t.g.dataset.sec;
    const list = sorted(docs.filter(x => x.id !== d.d.id && !x.pinned && (sec ? x.sec === sec : !x.sec)));
    const i = t.before ? list.findIndex(x => x.id === t.before.dataset.id) : -1;
    const order = i < 0 ? (list.length ? (list[list.length - 1].order ?? 0) + 1000 : -Date.now())
      : ((i > 0 ? list[i - 1].order ?? 0 : (list[i].order ?? 0) - 2000) + (list[i].order ?? 0)) / 2;
    act("Link moved", g => write(g, d.d.id, { sec, order }));
    render();
  }

  function attach(col) {
    col.where("kind", "==", "doc").onSnapshot(snap => { docs = snap.docs.map(x => ({ id: x.id, ...x.data() })); render(); }, () => showErr(true));
    col.doc(SECDOC).onSnapshot(snap => { secData = snap.exists ? snap.data() : null; render(); }, () => showErr(true));
  }

  function init() {
    inited = true;
    $("dcAdd").addEventListener("submit", e => { e.preventDefault(); add($("dcUrl").value); });
    $("dcUrl").addEventListener("input", () => { if (dupeFor) { dupeFor = null; $("dcDupe").hidden = true; } });
    $("dcQ").addEventListener("input", e => { query = e.target.value.trim(); render(); });
    $("dcNewSec").onclick = () => {
      if (!App.userCol) return;
      const s = { id: Math.random().toString(36).slice(2, 9), name: "New section" };
      act("Section added", g => saveSections(g, [...sections(), s])).then(() => setTimeout(() => {
        const name = [...document.querySelectorAll(".dc-group")].find(g => g.dataset.sec === s.id)?.querySelector(".dc-sname");
        if (!name) return;
        name.click();
        const r = document.createRange(); r.selectNodeContents(name); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      }, 150));
    };
    if (App.userCol) attach(App.userCol); else App.storeReady.push(attach);
    App.listeners.push(render);
  }

  return { init, onShow: render };
})();
