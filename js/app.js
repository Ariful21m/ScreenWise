/*
 * ScreenWise app: state, storage and DOM. All parsing and analysis lives in core.js (window.SW).
 */
(function () {
  "use strict";
  const VERSION = "1.0.0";
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = SW.escapeHtml;
  const STAGES = ["import", "duplicates", "screen", "fulltext", "report"];
  const DEFAULT_REASONS = [
    "Wrong population",
    "Wrong intervention or exposure",
    "Wrong comparator",
    "Wrong outcome",
    "Wrong study design",
    "Conference abstract or not peer reviewed",
    "Not in English",
    "Duplicate report of an included study",
  ];

  // ================================================================ project model
  function newProject() {
    const now = new Date().toISOString();
    return {
      app: "ScreenWise", version: 1, appVersion: VERSION,
      name: "Untitled review", reviewer: "", created: now, updated: now,
      protocol: { question: "", inclusion: "", exclusion: "", includeTerms: [], excludeTerms: [], reasons: DEFAULT_REASONS.slice() },
      sources: [], records: [], log: [],
      dedup: { threshold: 0.92, notDuplicates: [], preferKeep: [] },
      screening: { order: "relevance", usedRanking: false },
      prisma: { studies: null },
      kappa: null,
    };
  }

  function migrate(obj) {
    if (!obj || obj.app !== "ScreenWise" || !Array.isArray(obj.records)) throw new Error("This is not a ScreenWise backup file.");
    const base = newProject();
    const p = Object.assign(base, obj);
    p.protocol = Object.assign(newProject().protocol, obj.protocol || {});
    p.dedup = Object.assign(newProject().dedup, obj.dedup || {});
    p.screening = Object.assign(newProject().screening, obj.screening || {});
    p.prisma = Object.assign(newProject().prisma, obj.prisma || {});
    p.sources = obj.sources || [];
    p.log = obj.log || [];
    p.records.forEach((r) => {
      r.authors = r.authors || []; r.keywords = r.keywords || [];
      r.ft = Object.assign({ retrieved: null, decision: null, reason: "", note: "" }, r.ft || {});
      if (r.ta === undefined) r.ta = null;
    });
    return p;
  }

  let P = newProject();
  const ui = {
    stage: "import", filter: "todo", search: "", currentId: null, pendingIndex: 0, history: [],
    ftFilter: "all", ftSearch: "", ftOpen: new Set(), dupShown: 30, compare: null, methodsEdited: false,
  };

  // caches rebuilt when the record set or duplicate status changes
  let index = null, byIdMap = null;
  function invalidate() { index = null; byIdMap = null; }
  const unique = () => P.records.filter((r) => !r.dupOf);
  const getIndex = () => index || (index = SW.buildIndex(unique()));
  function byId(id) {
    if (!byIdMap) byIdMap = new Map(P.records.map((r) => [r.id, r]));
    return byIdMap.get(id);
  }

  // ================================================================ storage (IndexedDB, falls back to localStorage)
  const KEY = "screenwise:project";
  let idb = null, saveTimer = null;

  function openIDB() {
    return new Promise((resolve) => {
      try {
        const req = indexedDB.open("screenwise", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("kv");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch (e) { resolve(null); }
    });
  }
  function idbGet(key) {
    return new Promise((resolve) => {
      try {
        const rq = idb.transaction("kv").objectStore("kv").get(key);
        rq.onsuccess = () => resolve(rq.result);
        rq.onerror = () => resolve(undefined);
      } catch (e) { resolve(undefined); }
    });
  }
  function idbSet(key, val) {
    return new Promise((resolve, reject) => {
      try {
        const tx = idb.transaction("kv", "readwrite");
        tx.objectStore("kv").put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error);
      } catch (e) { reject(e); }
    });
  }
  function save() {
    P.updated = new Date().toISOString();
    setSaveState("saving");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 350);
  }
  async function persist() {
    try {
      const data = JSON.stringify(P);
      if (idb) await idbSet(KEY, data); else localStorage.setItem(KEY, data);
      setSaveState("saved");
    } catch (e) {
      setSaveState("error");
    }
  }
  async function loadSaved() {
    idb = await openIDB();
    let data = null;
    try { data = idb ? await idbGet(KEY) : localStorage.getItem(KEY); } catch (e) { /* ignore */ }
    if (data) {
      try { P = migrate(JSON.parse(data)); setSaveState("saved"); }
      catch (e) { toast("The review saved in this browser could not be read.", true); }
    } else setSaveState("empty");
  }
  function setSaveState(s) {
    const el = $("#saveState");
    el.classList.toggle("error", s === "error");
    el.textContent = {
      saving: "Saving…",
      saved: "✓ Saved in this browser",
      empty: "",
      error: "Not saved: browser storage is full or blocked. Save a backup now.",
    }[s];
  }

  // ================================================================ utilities
  function toast(msg, isError) {
    const t = document.createElement("div");
    t.className = "toast" + (isError ? " error" : "");
    t.textContent = msg;
    const box = $("#toasts");
    while (box.children.length >= 2) box.firstChild.remove();
    box.appendChild(t);
    setTimeout(() => t.remove(), isError ? 6000 : 3200);
  }
  function download(name, content, type) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: type || "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  const slug = () => (P.name || "review").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "review";
  const splitTerms = (s) => s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
  function hash(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src; s.onload = resolve;
      s.onerror = () => reject(new Error("Could not load " + src));
      document.head.appendChild(s);
    });
  }
  function readJSONFile(file) {
    return file.text().then((t) => JSON.parse(t));
  }
  function authorsShort(r, n = 6) {
    if (!r.authors.length) return "No authors listed";
    return r.authors.slice(0, n).join("; ") + (r.authors.length > n ? " et al." : "");
  }
  function links(r) {
    const out = [];
    if (r.doi) out.push(`<a href="https://doi.org/${encodeURI(r.doi)}" target="_blank" rel="noopener">DOI</a>`);
    if (/^\d+$/.test(r.pmid)) out.push(`<a href="https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(r.pmid)}/" target="_blank" rel="noopener">PubMed</a>`);
    out.push(`<a href="https://scholar.google.com/scholar?q=${encodeURIComponent(r.title)}" target="_blank" rel="noopener">Google Scholar</a>`);
    return out.join("");
  }

  // ================================================================ import
  function addSource(fileName, parsed) {
    const id = "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    parsed.records.forEach((r) => { r.fileId = id; });
    P.sources.push({ id, database: parsed.database, file: fileName, format: parsed.format, count: parsed.records.length, added: new Date().toISOString() });
    P.records.push(...parsed.records);
  }

  async function importFiles(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    let added = 0;
    const errors = [];
    for (const f of files) {
      if (P.sources.some((s) => s.file === f.name) &&
          !confirm(`"${f.name}" was already imported. Import it again? Its records would all be flagged as duplicates.`)) continue;
      try {
        const parsed = SW.parseFile(await f.text(), f.name);
        if (!parsed.records.length) { errors.push(`${f.name}: no records found`); continue; }
        addSource(f.name, parsed);
        added += parsed.records.length;
      } catch (e) {
        errors.push(`${f.name}: ${e.message}`);
      }
    }
    if (added) {
      const dups = runDedup();
      save();
      toast(`Imported ${added} records. ${dups} duplicates flagged so far.`);
    }
    errors.forEach((e) => toast(e, true));
    render();
  }

  async function loadDemo() {
    if (P.records.length && !confirm("Load the demo? It replaces the review stored in this browser. Save a backup first if you need it.")) return;
    try {
      if (!window.SW_SAMPLES) await loadScript("js/sample-data.js");
    } catch (e) { toast(e.message, true); return; }
    P = newProject();
    P.name = "Demo: vision transformers for early disease detection";
    Object.assign(P.protocol, {
      question: "In medical imaging, do vision transformer models support the early detection of disease?",
      inclusion: "Primary studies on human medical images\nVision transformer or hybrid transformer model\nEarly detection or screening outcome",
      exclusion: "Reviews and surveys\nNon-imaging or non-medical data\nAnimal studies\nCNN-only models\nPrognosis or advanced disease only",
      includeTerms: ["vision transformer*", "transformer*", "swin", "early", "screening"],
      excludeTerms: ["review", "survey", "mice", "murine", "satellite", "language model*", "survival"],
    });
    for (const s of window.SW_SAMPLES) addSource(s.name, SW.parseFile(s.text, s.name, s.database));
    resetUi();
    const dups = runDedup();
    fillProtocol();
    save();
    toast(`Demo loaded: ${P.records.length} fictional records, ${dups} duplicates flagged.`);
    render();
  }

  function renderImport() {
    const tb = $("#sourcesBody");
    if (!P.sources.length) {
      tb.innerHTML = `<tr><td colspan="5" class="muted">No files imported yet.</td></tr>`;
      $("#importSummary").textContent = "";
      return;
    }
    tb.innerHTML = P.sources.map((s) => `<tr data-id="${esc(s.id)}">
      <td><input class="inline" data-act="rename" value="${esc(s.database)}" aria-label="Database name for ${esc(s.file)}"></td>
      <td>${esc(s.file)}</td><td>${esc(s.format.toUpperCase())}</td><td class="num">${s.count}</td>
      <td><button class="btn tiny ghost" data-act="remove">Remove</button></td></tr>`).join("");
    const u = unique().length;
    $("#importSummary").innerHTML = `${P.records.length} records imported, ${P.records.length - u} duplicates, <b>${u} unique records</b> to screen. <a href="#duplicates">Check duplicates →</a>`;
  }

  function fillProtocol() {
    $("#projName").value = P.name;
    $("#fReviewer").value = P.reviewer || "";
    $("#fQuestion").value = P.protocol.question;
    $("#fInclusion").value = P.protocol.inclusion;
    $("#fExclusion").value = P.protocol.exclusion;
    $("#fIncTerms").value = P.protocol.includeTerms.join(", ");
    $("#fExcTerms").value = P.protocol.excludeTerms.join(", ");
    $("#fReasons").value = P.protocol.reasons.join("\n");
  }

  // ================================================================ duplicates
  function runDedup() {
    const groups = SW.findDuplicates(P.records, P.dedup.threshold, P.dedup.notDuplicates);
    const prefer = new Set(P.dedup.preferKeep);
    for (const g of groups) {
      const all = [g.keep, ...g.remove];
      const p = all.find((id) => prefer.has(id));
      if (p && p !== g.keep) { g.keep = p; g.remove = all.filter((id) => id !== p); }
    }
    SW.applyDuplicates(P.records, groups);
    invalidate();
    return groups.reduce((s, g) => s + g.remove.length, 0);
  }

  function currentGroups() {
    const m = new Map();
    P.records.forEach((r) => {
      if (!r.dupOf) return;
      if (!m.has(r.dupOf)) m.set(r.dupOf, []);
      m.get(r.dupOf).push(r);
    });
    const rank = (reason) => (reason.startsWith("similar") ? 0 : reason === "same title" ? 1 : 2);
    return [...m.entries()]
      .map(([keep, removed]) => ({ keep: byId(keep), removed, reason: removed[0].dupReason || "duplicate" }))
      .filter((g) => g.keep)
      .sort((a, b) => rank(a.reason) - rank(b.reason));
  }

  function recMeta(r) {
    return [esc(r.source), r.year || "no year", r.journal ? `<i>${esc(r.journal)}</i>` : "", r.doi ? esc(r.doi) : "no DOI",
      r.abstract ? "abstract" : "<b>no abstract</b>"].filter(Boolean).join(" · ");
  }

  function renderDuplicates() {
    const groups = currentGroups();
    const removed = groups.reduce((s, g) => s + g.removed.length, 0);
    const fuzzy = groups.filter((g) => g.reason.startsWith("similar")).length;
    $("#dupStats").innerHTML = [
      [P.records.length, "records imported"], [groups.length, "duplicate groups"],
      [fuzzy, "groups to check (similar titles)"], [removed, "duplicates removed"], [P.records.length - removed, "unique records"],
    ].map(([n, l]) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`).join("");
    $("#dupThreshold").value = P.dedup.threshold;
    $("#dupThresholdOut").textContent = Math.round(P.dedup.threshold * 100) + "%";
    const screened = unique().some((r) => r.ta);
    const warn = $("#dupWarn");
    warn.hidden = !screened;
    warn.textContent = "Screening has started. Changing duplicates keeps all decisions, but a record that becomes a duplicate no longer counts.";

    const list = $("#dupList");
    if (!P.records.length) { list.innerHTML = `<div class="card empty muted">Import some records first.</div>`; $("#dupMore").hidden = true; return; }
    if (!groups.length) { list.innerHTML = `<div class="card empty muted">No duplicates found.</div>`; $("#dupMore").hidden = true; return; }
    list.innerHTML = groups.slice(0, ui.dupShown).map((g) => `
      <article class="dup-group" data-keep="${esc(g.keep.id)}">
        <header><span><span class="pill ${g.reason.startsWith("similar") ? "fuzzy" : ""}">${esc(g.reason)}</span></span><span>${g.removed.length + 1} records</span></header>
        <div class="dup-rec"><span class="tag keep">Kept</span>
          <div><div class="t">${esc(g.keep.title)}</div><div class="m">${recMeta(g.keep)}</div></div><span></span></div>
        ${g.removed.map((r) => `<div class="dup-rec" data-id="${esc(r.id)}"><span class="tag rm">Removed</span>
          <div><div class="t">${esc(r.title)}</div><div class="m">${recMeta(r)}</div></div>
          <div class="dup-actions"><button class="btn tiny ghost" data-act="notdup">Not a duplicate</button>
          <button class="btn tiny ghost" data-act="keepthis">Keep this copy</button></div></div>`).join("")}
      </article>`).join("");
    const more = $("#dupMore");
    more.hidden = groups.length <= ui.dupShown;
    more.textContent = `Show more groups (${groups.length - ui.dupShown} left)`;
  }

  function notDuplicate(id) {
    const r = byId(id);
    const keep = byId(r.dupOf);
    const members = [keep, ...P.records.filter((x) => x.dupOf === keep.id)];
    members.forEach((m) => { if (m.id !== id) P.dedup.notDuplicates.push(id + "|" + m.id); });
    runDedup(); save(); render();
    toast("Marked as a separate record.");
  }
  function keepThis(id) {
    const r = byId(id);
    const keepId = r.dupOf;
    const members = new Set([keepId, ...P.records.filter((x) => x.dupOf === keepId).map((x) => x.id)]);
    P.dedup.preferKeep = P.dedup.preferKeep.filter((x) => !members.has(x)).concat(id);
    runDedup(); save(); render();
    toast("This copy is now kept.");
  }

  // ================================================================ title / abstract screening
  function screenQueue() {
    const uniq = unique();
    const f = ui.filter;
    let list = uniq.filter((r) => (f === "all" ? true : f === "todo" ? !r.ta : r.ta === f));
    const q = ui.search.trim().toLowerCase();
    if (q) list = list.filter((r) => (r.title + " " + r.abstract + " " + r.authors.join(" ") + " " + r.keywords.join(" ")).toLowerCase().includes(q));
    if (P.screening.order === "relevance") {
      const scores = SW.relevanceScores(uniq, P.protocol.includeTerms, P.protocol.excludeTerms, getIndex());
      list.sort((a, b) => scores.get(b.id) - scores.get(a.id));
    } else if (P.screening.order === "random") {
      list.sort((a, b) => hash(a.id) - hash(b.id));
    }
    return list;
  }

  function streakOfExcludes() {
    let n = 0;
    for (let i = P.log.length - 1; i >= 0; i--) {
      const d = P.log[i].d;
      if (d === "include") break;
      if (d === "exclude") n++;
    }
    return n;
  }

  function renderScreen() {
    const uniq = unique();
    const n = uniq.length;
    const cnt = { include: 0, exclude: 0, maybe: 0 };
    uniq.forEach((r) => { if (r.ta) cnt[r.ta]++; });
    const done = cnt.include + cnt.exclude;
    const pct = (x) => (n ? (100 * x) / n : 0) + "%";
    $("#pInc").style.width = pct(cnt.include);
    $("#pMay").style.width = pct(cnt.maybe);
    $("#pExc").style.width = pct(cnt.exclude);
    $("#pText").innerHTML = `<b>${done} of ${n}</b> decided · <span style="color:var(--inc)">${cnt.include} included</span> · <span style="color:var(--exc)">${cnt.exclude} excluded</span> · <span style="color:var(--may)">${cnt.maybe} maybe</span> · ${n - done - cnt.maybe} not screened`;
    $("#sFilter").value = ui.filter;
    $("#sOrder").value = P.screening.order;
    if (document.activeElement !== $("#sSearch")) $("#sSearch").value = ui.search;

    const pr = P.protocol;
    $("#criteriaBox").innerHTML = `<dl>
      <dt>Question</dt><dd>${esc(pr.question) || "<em>Not set (step 1)</em>"}</dd>
      <dt>Include</dt><dd>${esc(pr.inclusion) || "<em>Not set</em>"}</dd>
      <dt>Exclude</dt><dd>${esc(pr.exclusion) || "<em>Not set</em>"}</dd></dl>`;

    const queue = screenQueue();
    let i = queue.findIndex((r) => r.id === ui.currentId);
    if (i === -1 && queue.length) {
      i = P.screening.order === "relevance" && ui.filter === "todo" ? 0 : Math.min(ui.pendingIndex, queue.length - 1);
      ui.currentId = queue[i].id;
    }
    const card = $("#recCard");
    if (!n) {
      card.innerHTML = `<div class="empty"><h2>No records yet</h2><p class="muted">Import your search results first.</p><a class="btn" href="#import">Go to import</a></div>`;
    } else if (!queue.length) {
      const allDone = !uniq.some((r) => !r.ta || r.ta === "maybe");
      card.innerHTML = `<div class="empty">${ui.filter === "todo" && !ui.search
        ? `<h2>All records have a decision</h2><p class="muted">${cnt.maybe ? `${cnt.maybe} records are marked Maybe. Resolve them before full-text screening.` : "Title and abstract screening is complete."}</p>
           <div class="row gap" style="justify-content:center">${cnt.maybe ? `<button class="btn ghost" data-goto-filter="maybe">Review Maybe records</button>` : ""}<a class="btn" href="#fulltext">Go to full text</a></div>`
        : `<h2>Nothing matches this view</h2><p class="muted">Change the filter or clear the search.</p>`}</div>`;
      if (allDone) ui.currentId = null;
    } else {
      const r = queue[i];
      const inc = pr.includeTerms, exc = pr.excludeTerms;
      const ranked = P.screening.order === "relevance";
      const hasIncludes = cnt.include > 0;
      const streak = streakOfExcludes();
      card.innerHTML = `
        <div class="rec-head"><span>Record ${i + 1} of ${queue.length} in this view</span>
          <span>${ranked ? (hasIncludes ? "Ordered by predicted relevance" : "Ordered by your keywords until the first include") : P.screening.order === "random" ? "Shuffled order" : "Import order"}</span></div>
        <h2 class="rec-title">${SW.highlight(r.title, inc, exc)}</h2>
        <p class="rec-meta">${esc(authorsShort(r))} · <b>${esc(r.year || "no year")}</b>${r.journal ? ` · <i>${esc(r.journal)}</i>` : ""} · ${esc(r.source)}</p>
        <div class="rec-abstract">${r.abstract ? SW.highlight(r.abstract, inc, exc) : `<em class="muted">No abstract in the export. Decide on the title, or mark Maybe and check the paper.</em>`}</div>
        ${r.keywords.length ? `<p class="rec-kw">${r.keywords.map((k) => `<span class="chip">${SW.highlight(k, inc, exc)}</span>`).join("")}</p>` : ""}
        <p class="rec-links">${links(r)}</p>
        <div class="decide">
          <button class="dec inc ${r.ta === "include" ? "on" : ""}" data-dec="include" aria-pressed="${r.ta === "include"}"><kbd>I</kbd>Include</button>
          <button class="dec may ${r.ta === "maybe" ? "on" : ""}" data-dec="maybe" aria-pressed="${r.ta === "maybe"}"><kbd>M</kbd>Maybe</button>
          <button class="dec exc ${r.ta === "exclude" ? "on" : ""}" data-dec="exclude" aria-pressed="${r.ta === "exclude"}"><kbd>E</kbd>Exclude</button>
        </div>
        <div class="rec-nav">
          <button class="btn ghost" data-nav="prev" ${i === 0 ? "disabled" : ""}>← Previous</button>
          <button class="btn ghost" data-nav="undo" ${ui.history.length ? "" : "disabled"}>Undo <kbd>U</kbd></button>
          <button class="btn ghost" data-nav="next" ${i >= queue.length - 1 ? "disabled" : ""}>Next →</button>
        </div>
        <label class="note-field">Note <input id="recNote" value="${esc(r.note || "")}" placeholder="Optional, e.g. why you excluded it"></label>
        ${ranked && hasIncludes && streak >= 20 ? `<p class="hint warn">Your last ${streak} decisions were exclusions. With relevance ordering this often means most relevant records have already been found. Keep screening unless your protocol defines a stopping rule.</p>` : ""}`;
    }

    $("#queueTitle").textContent = `${queue.length} records${queue.length > 200 ? " (first 200 shown)" : ""}`;
    $("#queueList").innerHTML = queue.slice(0, 200).map((r) => `<li data-id="${esc(r.id)}" class="${r.id === ui.currentId ? "cur" : ""}">
      <span class="dot ${r.ta || ""}" title="${r.ta || "not screened"}"></span><span>${esc(r.title)}</span><span class="qy">${esc(r.year)}</span></li>`).join("");
    const cur = $("#queueList li.cur");
    if (cur) cur.scrollIntoView({ block: "nearest" });
  }

  function decide(value) {
    const r = byId(ui.currentId);
    if (!r || r.dupOf) return;
    const queue = screenQueue();
    const i = queue.findIndex((x) => x.id === r.id);
    if (r.ta === value) { move(1); return; }
    ui.history.push({ id: r.id, prev: r.ta });
    r.ta = value;
    P.log.push({ id: r.id, d: value, t: Date.now() });
    if (P.screening.order === "relevance") P.screening.usedRanking = true;
    if (ui.filter === "all" || ui.filter === value) {
      ui.currentId = queue[i + 1] ? queue[i + 1].id : r.id;
    } else {
      ui.currentId = null;
      ui.pendingIndex = Math.max(0, i);
    }
    save();
    render();
  }

  function move(step) {
    const queue = screenQueue();
    const i = queue.findIndex((x) => x.id === ui.currentId);
    const j = i + step;
    if (j >= 0 && j < queue.length) { ui.currentId = queue[j].id; render(); }
  }

  function undo() {
    const h = ui.history.pop();
    if (!h) { toast("Nothing to undo."); return; }
    const r = byId(h.id);
    if (r) {
      r.ta = h.prev;
      for (let k = P.log.length - 1; k >= 0; k--) if (P.log[k].id === h.id) { P.log.splice(k, 1); break; }
      ui.currentId = r.id;
      const visible = ui.filter === "all" || (ui.filter === "todo" ? !r.ta : r.ta === ui.filter);
      if (!visible) ui.filter = "all";
      ui.search = "";
    }
    save();
    render();
    toast("Decision undone.");
  }

  // ================================================================ full text
  function renderFulltext() {
    const uniq = unique();
    const sought = uniq.filter((r) => r.ta === "include");
    const maybes = uniq.filter((r) => r.ta === "maybe").length;
    const st = { include: 0, exclude: 0, notret: 0, todo: 0 };
    sought.forEach((r) => {
      if (r.ft.retrieved === false) st.notret++;
      else if (r.ft.decision) st[r.ft.decision]++;
      else st.todo++;
    });
    $("#ftStats").innerHTML = [[sought.length, "reports sought"], [st.todo, "not assessed yet"], [st.include, "included"], [st.exclude, "excluded"], [st.notret, "not retrievable"]]
      .map(([n, l]) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`).join("");
    const warn = $("#ftWarn");
    warn.hidden = !maybes;
    warn.innerHTML = `${maybes} records are still marked <b>Maybe</b> at title and abstract stage. <a href="#screen" data-goto-filter="maybe">Resolve them</a>.`;
    $("#ftFilter").value = ui.ftFilter;

    const q = ui.ftSearch.trim().toLowerCase();
    const list = sought.filter((r) => {
      const s = r.ft.retrieved === false ? "notret" : r.ft.decision || "todo";
      if (ui.ftFilter !== "all" && s !== ui.ftFilter) return false;
      return !q || (r.title + " " + r.authors.join(" ")).toLowerCase().includes(q);
    });
    const box = $("#ftList");
    if (!sought.length) {
      box.innerHTML = `<div class="card empty muted">No records have been included at title and abstract stage yet.</div>`;
      return;
    }
    if (!list.length) { box.innerHTML = `<div class="card empty muted">Nothing matches this view.</div>`; return; }
    const reasons = P.protocol.reasons;
    box.innerHTML = list.map((r) => {
      const extra = r.ft.reason && !reasons.includes(r.ft.reason) ? [r.ft.reason] : [];
      const val = r.ft.decision === "include" ? "include" : r.ft.decision === "exclude" ? "exclude::" + r.ft.reason : "";
      const open = ui.ftOpen.has(r.id);
      return `<div class="ft-row ${ftClass(r)}" data-id="${esc(r.id)}">
        <div>
          <button class="ft-title" aria-expanded="${open}">${esc(r.title)}</button>
          <div class="ft-meta">${esc(authorsShort(r, 4))} · ${esc(r.year)}${r.journal ? " · " + esc(r.journal) : ""}</div>
          <div class="ft-links">${links(r)}</div>
          <div class="ft-abs" ${open ? "" : "hidden"}>${esc(r.abstract || "No abstract.")}${r.note ? `<p class="muted small">Screening note: ${esc(r.note)}</p>` : ""}</div>
        </div>
        <div class="ft-ctrl">
          <label class="chk"><input type="checkbox" data-act="notret" ${r.ft.retrieved === false ? "checked" : ""}> Full text could not be retrieved</label>
          <select data-act="ftdec" aria-label="Full-text decision" ${r.ft.retrieved === false ? "disabled" : ""}>
            <option value="">Not assessed yet</option>
            <option value="include" ${val === "include" ? "selected" : ""}>Include in review</option>
            <optgroup label="Exclude, reason:">
              ${reasons.concat(extra).map((x) => `<option value="exclude::${esc(x)}" ${val === "exclude::" + x ? "selected" : ""}>${esc(x)}</option>`).join("")}
            </optgroup>
          </select>
          <input type="text" data-act="ftnote" value="${esc(r.ft.note || "")}" placeholder="Note (optional)" aria-label="Full-text note">
        </div>
      </div>`;
    }).join("");
  }
  function ftClass(r) {
    return r.ft.retrieved === false ? "notret" : r.ft.decision || "";
  }

  // ================================================================ report
  function counts() { return SW.prismaCounts(P); }

  function currentSVG() {
    const c = counts();
    return SW.prismaSVG(c, { studies: P.prisma.studies, provisional: c.taPending + c.ftPending > 0 });
  }

  function renderReport() {
    const c = counts();
    const warns = [];
    if (!P.records.length) warns.push("Import records first. The diagram below is empty.");
    if (c.taPending) warns.push(`${c.taPending} records still need a title and abstract decision (including Maybe). <a href="#screen">Continue screening</a>.`);
    if (c.ftPending) warns.push(`${c.ftPending} full-text reports are not assessed yet. <a href="#fulltext">Continue</a>.`);
    $("#reportWarn").innerHTML = warns.length
      ? `<div class="warn"><b>The diagram is provisional.</b><br>${warns.join("<br>")}</div>`
      : `<div class="ok">Screening is complete. The diagram and exports are final.</div>`;
    $("#prismaBox").innerHTML = currentSVG();
    if (document.activeElement !== $("#fStudies")) $("#fStudies").value = P.prisma.studies == null ? "" : P.prisma.studies;
    $("#fStudies").placeholder = String(c.included);
    if (!ui.methodsEdited) $("#methodsText").value = methodsText(c);
    renderCompare();
  }

  function methodsText(c) {
    return SW.methodsParagraph(c || counts(), {
      threshold: P.dedup.threshold, ranking: P.screening.usedRanking,
      reviewers: P.kappa ? 2 : 1, kappa: P.kappa,
    });
  }

  function renderCompare() {
    const box = $("#cmpResult");
    const k = P.kappa;
    if (!k) { box.innerHTML = ""; return; }
    const res = ui.compare;
    box.innerHTML = `<div class="kappa">
        <div class="stat"><b>${isFinite(k.kappa) ? k.kappa.toFixed(2) : "n/a"}</b><span>Cohen's κ (${esc(SW.kappaLabel(k.kappa))})</span></div>
        <div class="stat"><b>${isFinite(k.agreement) ? Math.round(k.agreement * 100) + "%" : "n/a"}</b><span>raw agreement</span></div>
        <div class="stat"><b>${k.n}</b><span>records both decided</span></div></div>
      <p class="small muted">Compared with ${esc(k.other || "the other reviewer")} on ${new Date(k.at).toLocaleString()}. Maybe decisions are left out.</p>
      ${res ? (res.conflicts.length ? `<h3>${res.conflicts.length} conflicts to discuss</h3><div class="conflicts"><table class="table small">
        <thead><tr><th>Title</th><th>You</th><th>Other</th><th></th></tr></thead><tbody>
        ${res.conflicts.map((x) => `<tr><td>${esc(x.title)}</td><td>${x.mine}</td><td>${x.theirs}</td><td><button class="btn tiny ghost" data-open="${esc(x.id)}">Open</button></td></tr>`).join("")}
        </tbody></table></div>` : `<p class="ok">No conflicts.</p>`) : ""}`;
  }

  async function compareWith(file) {
    try {
      const other = migrate(await readJSONFile(file));
      const res = SW.compareReviewers(P.records, other.records);
      if (!res.n) { toast("No records were decided by both reviewers. Did the other reviewer start from your blank copy?", true); return; }
      ui.compare = res;
      P.kappa = { kappa: res.kappa, agreement: res.agreement, n: res.n, other: other.reviewer || other.name, at: new Date().toISOString() };
      ui.methodsEdited = false;
      save(); render();
      toast(`Agreement computed on ${res.n} records.`);
    } catch (e) { toast(e.message || "Could not read that file.", true); }
  }

  function svgToPng(svg, name) {
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    img.onload = () => {
      const scale = 2.5;
      const cv = document.createElement("canvas");
      cv.width = img.width * scale; cv.height = img.height * scale;
      const ctx = cv.getContext("2d");
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      cv.toBlob((b) => download(name, b), "image/png");
    };
    img.onerror = () => toast("PNG export failed in this browser. Use SVG instead.", true);
    img.src = url;
  }

  function exportFile(kind) {
    const s = slug();
    const included = unique().filter((r) => r.ta === "include" && r.ft.retrieved !== false && r.ft.decision === "include");
    const date = new Date().toISOString().slice(0, 10);
    if (kind === "included-csv") {
      if (!included.length) return toast("No studies are included at full-text stage yet.", true);
      download(`${s}-included-${date}.csv`, "﻿" + SW.toCSV([["Title", "Authors", "Year", "Journal", "DOI", "PMID", "Database", "Full-text note"],
        ...included.map((r) => [r.title, r.authors.join("; "), r.year, r.journal, r.doi, r.pmid, r.source, r.ft.note || ""])]), "text/csv;charset=utf-8");
    } else if (kind === "included-ris") {
      if (!included.length) return toast("No studies are included at full-text stage yet.", true);
      download(`${s}-included-${date}.ris`, SW.toRIS(included), "application/x-research-info-systems");
    } else if (kind === "decisions-csv") {
      if (!P.records.length) return toast("Nothing to export yet.", true);
      const rows = P.records.map((r) => {
        const keep = r.dupOf ? byId(r.dupOf) : null;
        return [r.id, r.title, r.authors.join("; "), r.year, r.journal, r.doi, r.pmid, r.source,
          keep ? "yes" : "no", keep ? keep.title : "", r.dupReason || "",
          r.dupOf ? "" : r.ta || "not screened", r.note || "",
          r.ta === "include" ? (r.ft.retrieved === false ? "no" : r.ft.retrieved ? "yes" : "") : "",
          r.ta === "include" ? r.ft.decision || (r.ft.retrieved === false ? "" : "not assessed") : "",
          r.ta === "include" && r.ft.decision === "exclude" ? r.ft.reason : "", r.ft.note || ""];
      });
      download(`${s}-all-decisions-${date}.csv`, "﻿" + SW.toCSV([["ID", "Title", "Authors", "Year", "Journal", "DOI", "PMID", "Database",
        "Duplicate", "Duplicate of", "Duplicate reason", "Title/abstract decision", "Title/abstract note",
        "Full text retrieved", "Full-text decision", "Full-text exclusion reason", "Full-text note"], ...rows]), "text/csv;charset=utf-8");
    } else if (kind === "backup") {
      download(`${s}-screenwise-${date}.json`, JSON.stringify(P), "application/json");
    } else if (kind === "blank") {
      const blank = JSON.parse(JSON.stringify(P));
      blank.records.forEach((r) => { r.ta = null; r.note = ""; r.ft = { retrieved: null, decision: null, reason: "", note: "" }; });
      Object.assign(blank, { log: [], kappa: null, reviewer: "", name: P.name + " (second reviewer)" });
      blank.screening.usedRanking = false;
      download(`${s}-blank-for-second-reviewer.json`, JSON.stringify(blank), "application/json");
    }
  }

  // ================================================================ rendering
  function renderStepper() {
    const uniq = unique();
    const decided = uniq.filter((r) => r.ta === "include" || r.ta === "exclude").length;
    const sought = uniq.filter((r) => r.ta === "include");
    const ftDone = sought.filter((r) => r.ft.retrieved === false || r.ft.decision).length;
    const c = counts();
    $("#cnt-import").textContent = P.records.length ? P.records.length : "";
    $("#cnt-duplicates").textContent = P.records.length ? `−${P.records.length - uniq.length}` : "";
    $("#cnt-screen").textContent = uniq.length ? `${decided}/${uniq.length}` : "";
    $("#cnt-fulltext").textContent = sought.length ? `${ftDone}/${sought.length}` : "";
    $("#cnt-report").textContent = c.included ? `${c.included} included` : "";
    $$(".steps a").forEach((a) => {
      const on = a.dataset.stage === ui.stage;
      a.classList.toggle("active", on);
      if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    if (document.activeElement !== $("#projName")) $("#projName").value = P.name;
    document.title = (P.records.length ? P.name + " · " : "") + "ScreenWise";
  }

  function render() {
    renderStepper();
    ({ import: renderImport, duplicates: renderDuplicates, screen: renderScreen, fulltext: renderFulltext, report: renderReport })[ui.stage]();
  }

  function go(stage) {
    if (!STAGES.includes(stage)) stage = "import";
    ui.stage = stage;
    $$(".stage").forEach((s) => { s.hidden = s.id !== "stage-" + stage; });
    render();
  }

  function resetUi() {
    Object.assign(ui, { filter: "todo", search: "", currentId: null, pendingIndex: 0, history: [], ftFilter: "all", ftSearch: "", dupShown: 30, compare: null, methodsEdited: false });
    ui.ftOpen = new Set();
    invalidate();
  }

  function replaceProject(p) {
    P = p;
    resetUi();
    fillProtocol();
    save();
    render();
  }

  // ================================================================ events
  function bind() {
    window.addEventListener("hashchange", () => go(location.hash.slice(1)));

    // header
    $("#projName").addEventListener("input", (e) => { P.name = e.target.value; save(); });
    $("#btnBackup").addEventListener("click", () => exportFile("backup"));
    $("#openProject").addEventListener("change", async (e) => {
      const f = e.target.files[0];
      e.target.value = "";
      if (!f) return;
      try {
        const p = migrate(await readJSONFile(f));
        if (P.records.length && !confirm(`Open "${p.name}"? It replaces the review stored in this browser.`)) return;
        replaceProject(p);
        toast(`Opened "${p.name}" with ${p.records.length} records.`);
      } catch (err) { toast(err.message || "Could not read that file.", true); }
    });
    $("#btnNew").addEventListener("click", () => {
      if (P.records.length && !confirm("Start a new, empty review? The current one is removed from this browser. Save a backup first if you need it.")) return;
      replaceProject(newProject());
      location.hash = "#import";
    });
    const help = $("#helpDialog");
    $("#btnHelp").addEventListener("click", () => help.showModal());

    // import
    const drop = $("#drop");
    $("#fileInput").addEventListener("change", (e) => { importFiles(e.target.files); e.target.value = ""; });
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove("over")));
    drop.addEventListener("drop", (e) => { e.preventDefault(); importFiles(e.dataTransfer.files); });
    $("#btnDemo").addEventListener("click", loadDemo);
    $("#sourcesBody").addEventListener("change", (e) => {
      if (e.target.dataset.act !== "rename") return;
      const id = e.target.closest("tr").dataset.id;
      const src = P.sources.find((s) => s.id === id);
      const name = e.target.value.trim() || src.database;
      src.database = name;
      P.records.forEach((r) => { if (r.fileId === id) r.source = name; });
      save(); render();
    });
    $("#sourcesBody").addEventListener("click", (e) => {
      if (e.target.dataset.act !== "remove") return;
      const id = e.target.closest("tr").dataset.id;
      const src = P.sources.find((s) => s.id === id);
      if (!confirm(`Remove ${src.file} and its ${src.count} records, including any decisions on them?`)) return;
      P.sources = P.sources.filter((s) => s.id !== id);
      P.records = P.records.filter((r) => r.fileId !== id);
      runDedup(); save(); render();
    });
    const protoField = (sel, fn) => $(sel).addEventListener("input", (e) => { fn(e.target.value); ui.methodsEdited = false; save(); });
    protoField("#fReviewer", (v) => { P.reviewer = v; });
    protoField("#fQuestion", (v) => { P.protocol.question = v; });
    protoField("#fInclusion", (v) => { P.protocol.inclusion = v; });
    protoField("#fExclusion", (v) => { P.protocol.exclusion = v; });
    protoField("#fIncTerms", (v) => { P.protocol.includeTerms = splitTerms(v); });
    protoField("#fExcTerms", (v) => { P.protocol.excludeTerms = splitTerms(v); });
    protoField("#fReasons", (v) => { P.protocol.reasons = v.split("\n").map((x) => x.trim()).filter(Boolean); });

    // duplicates
    $("#dupThreshold").addEventListener("input", (e) => { $("#dupThresholdOut").textContent = Math.round(e.target.value * 100) + "%"; });
    $("#dupThreshold").addEventListener("change", (e) => {
      P.dedup.threshold = +e.target.value;
      const n = runDedup(); save(); render();
      toast(`${n} duplicates at ${Math.round(P.dedup.threshold * 100)}% similarity.`);
    });
    $("#dupList").addEventListener("click", (e) => {
      const act = e.target.dataset.act;
      if (!act) return;
      const id = e.target.closest(".dup-rec").dataset.id;
      if (act === "notdup") notDuplicate(id); else if (act === "keepthis") keepThis(id);
    });
    $("#dupMore").addEventListener("click", () => { ui.dupShown += 30; render(); });

    // screening
    $("#sFilter").addEventListener("change", (e) => { ui.filter = e.target.value; ui.currentId = null; ui.pendingIndex = 0; render(); });
    $("#sOrder").addEventListener("change", (e) => { P.screening.order = e.target.value; ui.currentId = null; ui.pendingIndex = 0; save(); render(); });
    $("#sSearch").addEventListener("input", (e) => { ui.search = e.target.value; ui.currentId = null; ui.pendingIndex = 0; render(); });
    $("#recCard").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.dec) decide(b.dataset.dec);
      else if (b.dataset.nav === "prev") move(-1);
      else if (b.dataset.nav === "next") move(1);
      else if (b.dataset.nav === "undo") undo();
    });
    $("#recCard").addEventListener("input", (e) => {
      if (e.target.id !== "recNote") return;
      const r = byId(ui.currentId);
      if (r) { r.note = e.target.value; save(); }
    });
    $("#queueList").addEventListener("click", (e) => {
      const li = e.target.closest("li");
      if (li) { ui.currentId = li.dataset.id; render(); }
    });
    document.addEventListener("click", (e) => {
      const g = e.target.closest("[data-goto-filter]");
      if (g) { e.preventDefault(); ui.filter = g.dataset.gotoFilter; ui.currentId = null; location.hash = "#screen"; if (ui.stage === "screen") render(); }
      const o = e.target.closest("[data-open]");
      if (o) { ui.filter = "all"; ui.search = ""; ui.currentId = o.dataset.open; location.hash = "#screen"; }
    });
    document.addEventListener("keydown", (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      if (["input", "textarea", "select"].includes(tag) || e.target.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) {
        if (e.key === "Escape" && e.target.id === "sSearch") e.target.blur();
        return;
      }
      if (e.key === "?") { help.showModal(); return; }
      if (ui.stage !== "screen" || help.open) return;
      const k = e.key.toLowerCase();
      if (k === "i") decide("include");
      else if (k === "e") decide("exclude");
      else if (k === "m") decide("maybe");
      else if (k === "u") undo();
      else if (e.key === "ArrowRight") move(1);
      else if (e.key === "ArrowLeft") move(-1);
      else if (e.key === "/") { e.preventDefault(); $("#sSearch").focus(); }
      else return;
      e.preventDefault();
    });

    // full text
    $("#ftFilter").addEventListener("change", (e) => { ui.ftFilter = e.target.value; render(); });
    $("#ftSearch").addEventListener("input", (e) => { ui.ftSearch = e.target.value; render(); });
    $("#ftList").addEventListener("click", (e) => {
      const t = e.target.closest(".ft-title");
      if (!t) return;
      const row = t.closest(".ft-row");
      const abs = $(".ft-abs", row);
      abs.hidden = !abs.hidden;
      t.setAttribute("aria-expanded", String(!abs.hidden));
      if (abs.hidden) ui.ftOpen.delete(row.dataset.id); else ui.ftOpen.add(row.dataset.id);
    });
    $("#ftList").addEventListener("change", (e) => {
      const row = e.target.closest(".ft-row");
      if (!row) return;
      const r = byId(row.dataset.id);
      const act = e.target.dataset.act;
      if (act === "notret") {
        r.ft.retrieved = e.target.checked ? false : null;
        if (e.target.checked) { r.ft.decision = null; r.ft.reason = ""; }
      } else if (act === "ftdec") {
        const v = e.target.value;
        if (!v) { r.ft.decision = null; r.ft.reason = ""; }
        else if (v === "include") { r.ft.decision = "include"; r.ft.reason = ""; r.ft.retrieved = true; }
        else { r.ft.decision = "exclude"; r.ft.reason = v.slice(9); r.ft.retrieved = true; }
      } else return;
      save();
      renderStepper();
      renderFulltext();
    });
    $("#ftList").addEventListener("input", (e) => {
      if (e.target.dataset.act !== "ftnote") return;
      byId(e.target.closest(".ft-row").dataset.id).ft.note = e.target.value;
      save();
    });

    // report
    $("#dlSvg").addEventListener("click", () => download(`${slug()}-prisma-2020.svg`, currentSVG(), "image/svg+xml"));
    $("#dlPng").addEventListener("click", () => svgToPng(currentSVG(), `${slug()}-prisma-2020.png`));
    $("#fStudies").addEventListener("input", (e) => {
      P.prisma.studies = e.target.value === "" ? null : Math.max(0, Math.round(+e.target.value));
      save();
      $("#prismaBox").innerHTML = currentSVG();
    });
    $$("[data-export]").forEach((b) => b.addEventListener("click", () => exportFile(b.dataset.export)));
    $("#cmpFile").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) compareWith(f); });
    $("#methodsText").addEventListener("input", () => { ui.methodsEdited = true; });
    $("#methodsRegen").addEventListener("click", () => { ui.methodsEdited = false; $("#methodsText").value = methodsText(); });
    $("#methodsCopy").addEventListener("click", async () => {
      const t = $("#methodsText");
      try { await navigator.clipboard.writeText(t.value); toast("Copied."); }
      catch (e) { t.select(); document.execCommand("copy"); toast("Copied."); }
    });
  }

  // ================================================================ start
  async function start() {
    bind();
    await loadSaved();
    fillProtocol();
    go(location.hash.slice(1) || (P.records.length ? "screen" : "import"));
    if (!location.hash) history.replaceState(null, "", "#" + ui.stage);
  }
  // exposed for automated browser tests
  window.ScreenWiseApp = { get project() { return P; }, VERSION };
  start();
})();
