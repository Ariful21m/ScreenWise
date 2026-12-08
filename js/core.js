/*
 * ScreenWise core: pure functions with no DOM access, so they can be unit-tested in Node.
 * Parsers (RIS, BibTeX, PubMed/MEDLINE, CSV), deduplication, TF-IDF relevance ranking,
 * PRISMA 2020 counts and Cohen's kappa for dual screening.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.SW = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ------------------------------------------------------------------ helpers
  let idCounter = 0;
  const newId = () => "r" + Date.now().toString(36) + (idCounter++).toString(36);

  const clean = (s) => (s == null ? "" : String(s)).replace(/\s+/g, " ").trim();

  function yearOf(s) {
    const m = clean(s).match(/(1[89]\d\d|20\d\d)/);
    return m ? m[1] : "";
  }

  function normDoi(doi) {
    let d = clean(doi).toLowerCase();
    d = d.replace(/^(https?:\/\/)?(dx\.)?doi\.org\//, "").replace(/^doi:\s*/, "");
    d = d.replace(/[.,;]+$/, "");
    return /^10\.\d{4,9}\//.test(d) ? d : "";
  }

  function normTitle(t) {
    return clean(t)
      .normalize("NFD").replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/<[^>]+>/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function makeRecord(fields, source) {
    return {
      id: newId(),
      source: source || "Unknown",
      title: clean(fields.title).replace(/^[{"]+|[}"]+$/g, ""),
      abstract: clean(fields.abstract),
      authors: (fields.authors || []).map(clean).filter(Boolean),
      year: yearOf(fields.year),
      journal: clean(fields.journal),
      doi: normDoi(fields.doi),
      pmid: clean(fields.pmid),
      keywords: (fields.keywords || []).map(clean).filter(Boolean),
      dupOf: null,
      dupReason: "",
      ta: null,
      note: "",
      ft: { retrieved: null, decision: null, reason: "" },
    };
  }

  // ------------------------------------------------------------------ RIS
  function parseRIS(text, source) {
    const out = [];
    let cur = null;
    let lastTag = null;
    for (const raw of text.replace(/\r/g, "").split("\n")) {
      const m = raw.match(/^([A-Z][A-Z0-9])  -( (.*))?$/);
      if (m) {
        const tag = m[1];
        const val = (m[3] || "").trim();
        lastTag = tag;
        if (tag === "TY") { cur = { authors: [], keywords: [] }; continue; }
        if (!cur) continue;
        if (tag === "ER") { if (cur.title) out.push(makeRecord(cur, source)); cur = null; continue; }
        switch (tag) {
          case "TI": case "T1": cur.title = cur.title ? cur.title + " " + val : val; break;
          case "AB": case "N2": cur.abstract = cur.abstract ? cur.abstract + " " + val : val; break;
          case "AU": case "A1": case "A2": cur.authors.push(val); break;
          case "PY": case "Y1": case "DA": if (!cur.year) cur.year = val; break;
          case "JO": case "JF": case "T2": case "JA": case "J2": if (!cur.journal) cur.journal = val; break;
          case "DO": cur.doi = val; break;
          case "KW": cur.keywords.push(val); break;
          case "AN": if (/^\d+$/.test(val)) cur.pmid = val; break;
          case "UR": if (!cur.doi && /doi\.org\//i.test(val)) cur.doi = val; break;
        }
      } else if (cur && lastTag && raw.trim()) {
        // continuation line (some exporters wrap long abstracts)
        if (lastTag === "AB" || lastTag === "N2") cur.abstract += " " + raw.trim();
        if (lastTag === "TI" || lastTag === "T1") cur.title += " " + raw.trim();
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ BibTeX
  function parseBibTeX(text, source) {
    const out = [];
    let i = 0;
    while ((i = text.indexOf("@", i)) !== -1) {
      const open = text.indexOf("{", i);
      if (open === -1) break;
      const type = text.slice(i + 1, open).trim().toLowerCase();
      // find matching closing brace of the entry
      let depth = 0, j = open;
      for (; j < text.length; j++) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") { depth--; if (depth === 0) break; }
      }
      const body = text.slice(open + 1, j);
      i = j + 1;
      if (["comment", "preamble", "string"].includes(type)) continue;
      const fields = {};
      const comma = body.indexOf(",");
      let k = comma === -1 ? body.length : comma + 1;
      while (k < body.length) {
        const eq = body.indexOf("=", k);
        if (eq === -1) break;
        const name = body.slice(k, eq).replace(/[\s,]/g, "").toLowerCase();
        let p = eq + 1;
        while (/\s/.test(body[p])) p++;
        let value = "";
        if (body[p] === "{") {
          let d = 0, q = p;
          for (; q < body.length; q++) {
            if (body[q] === "{") d++;
            else if (body[q] === "}") { d--; if (d === 0) break; }
          }
          value = body.slice(p + 1, q);
          k = q + 1;
        } else if (body[p] === '"') {
          const q = body.indexOf('"', p + 1);
          value = body.slice(p + 1, q);
          k = q + 1;
        } else {
          const q = body.indexOf(",", p);
          value = body.slice(p, q === -1 ? body.length : q);
          k = q === -1 ? body.length : q + 1;
        }
        fields[name] = value.replace(/[{}]/g, "").replace(/\\&/g, "&").replace(/\\["'`^~]?/g, "");
      }
      if (!fields.title) continue;
      out.push(makeRecord({
        title: fields.title,
        abstract: fields.abstract,
        authors: fields.author ? fields.author.split(/\s+and\s+/i) : [],
        year: fields.year || fields.date,
        journal: fields.journal || fields.booktitle,
        doi: fields.doi,
        pmid: fields.pmid,
        keywords: fields.keywords ? fields.keywords.split(/[;,]/) : [],
      }, source));
    }
    return out;
  }

  // ------------------------------------------------------------------ PubMed (MEDLINE / .nbib)
  function parsePubMed(text, source) {
    const out = [];
    for (const block of text.replace(/\r/g, "").split(/\n\s*\n(?=PMID-)/)) {
      const rec = { authors: [], keywords: [] };
      let tag = null;
      for (const line of block.split("\n")) {
        const m = line.match(/^([A-Z]{2,4})\s*- (.*)$/);
        let val;
        if (m) { tag = m[1]; val = m[2].trim(); }
        else if (tag && /^\s{4,}/.test(line)) { val = line.trim(); }
        else continue;
        const append = !m;
        switch (tag) {
          case "PMID": rec.pmid = val; break;
          case "TI": rec.title = append ? rec.title + " " + val : val; break;
          case "AB": rec.abstract = append ? rec.abstract + " " + val : val; break;
          case "FAU": if (!append) rec.authors.push(val); break;
          case "AU": if (!append) rec._au = (rec._au || []).concat(val); break;
          case "DP": rec.year = val; break;
          case "JT": rec.journal = val; break;
          case "TA": if (!rec.journal) rec.journal = val; break;
          case "LID": case "AID": if (/\[doi\]/.test(val) && !rec.doi) rec.doi = val.replace(/\s*\[doi\]/, ""); break;
          case "OT": case "MH": if (!append) rec.keywords.push(val.replace(/\*/g, "")); break;
        }
      }
      if (!rec.authors.length && rec._au) rec.authors = rec._au;
      if (rec.title) out.push(makeRecord(rec, source));
    }
    return out;
  }

  // ------------------------------------------------------------------ CSV / TSV
  function parseDelimited(text, delim) {
    const rows = [];
    let row = [], field = "", inQ = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQ) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
        } else field += c;
      } else if (c === '"') inQ = true;
      else if (c === delim) { row.push(field); field = ""; }
      else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
      else if (c !== "\r") field += c;
    }
    if (field.length || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((v) => v.trim() !== ""));
  }

  const CSV_MAP = {
    title: ["title", "ti", "article title", "document title"],
    abstract: ["abstract", "ab"],
    authors: ["authors", "author", "au", "author full names", "af"],
    year: ["year", "py", "publication year", "date", "publication date"],
    journal: ["source title", "journal", "so", "publication title", "source"],
    doi: ["doi", "di"],
    pmid: ["pmid", "pubmed id"],
    keywords: ["author keywords", "keywords", "de", "index keywords"],
  };

  function parseCSV(text, source) {
    const firstLine = text.split("\n")[0] || "";
    const delim = [",", "\t", ";"].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
    const rows = parseDelimited(text.replace(/^﻿/, ""), delim);
    if (rows.length < 2) return [];
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const col = {};
    for (const [key, names] of Object.entries(CSV_MAP)) {
      const idx = header.findIndex((h) => names.includes(h));
      if (idx !== -1) col[key] = idx;
    }
    if (col.title === undefined) throw new Error("CSV has no Title column.");
    return rows.slice(1).map((r) => {
      const get = (k) => (col[k] === undefined ? "" : r[col[k]] || "");
      const authorStr = get("authors");
      return makeRecord({
        title: get("title"),
        abstract: get("abstract"),
        authors: authorStr ? authorStr.split(/;\s*|\s+and\s+/) : [],
        year: get("year"),
        journal: get("journal"),
        doi: get("doi"),
        pmid: get("pmid"),
        keywords: get("keywords") ? get("keywords").split(/;\s*/) : [],
      }, source);
    }).filter((r) => r.title);
  }

  // ------------------------------------------------------------------ format detection
  function detectFormat(text, filename) {
    const name = (filename || "").toLowerCase();
    const head = text.slice(0, 3000);
    if (/^\s*TY  - /m.test(head)) return "ris";
    if (/^PMID- /m.test(head)) return "pubmed";
    if (/@\w+\s*\{/.test(head)) return "bibtex";
    if (name.endsWith(".ris")) return "ris";
    if (name.endsWith(".nbib") || name.endsWith(".txt")) return "pubmed";
    if (name.endsWith(".bib")) return "bibtex";
    return "csv";
  }

  function guessDatabase(text, filename, format) {
    const name = (filename || "").toLowerCase();
    const head = text.slice(0, 3000).toLowerCase();
    if (format === "pubmed" || name.includes("pubmed")) return "PubMed";
    if (name.includes("scopus") || head.includes("link,") && head.includes("eid")) return "Scopus";
    if (name.includes("savedrecs") || name.includes("wos") || /\bUT\b/.test(text.slice(0, 500)) && format === "csv") return "Web of Science";
    if (name.includes("ieee")) return "IEEE Xplore";
    if (name.includes("embase")) return "Embase";
    if (name.includes("scholar")) return "Google Scholar";
    return "";
  }

  function parseFile(text, filename, source) {
    const format = detectFormat(text, filename);
    const db = source || guessDatabase(text, filename, format) || "Other database";
    const parser = { ris: parseRIS, pubmed: parsePubMed, bibtex: parseBibTeX, csv: parseCSV }[format];
    return { format, database: db, records: parser(text, db) };
  }

  // ------------------------------------------------------------------ deduplication
  function bigrams(s) {
    const set = new Set();
    const t = s.replace(/ /g, "");
    for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
    return set;
  }

  function diceSimilarity(a, b) {
    if (!a.size || !b.size) return 0;
    let inter = 0;
    const [small, big] = a.size < b.size ? [a, b] : [b, a];
    for (const g of small) if (big.has(g)) inter++;
    return (2 * inter) / (a.size + b.size);
  }

  function completeness(r) {
    return (r.abstract ? 4 : 0) + (r.doi ? 2 : 0) + (r.authors.length ? 1 : 0) + (r.year ? 1 : 0) + (r.journal ? 1 : 0);
  }

  /**
   * Find duplicate groups. Returns [{keep: id, remove: [ids], reason}] and does not mutate records.
   * Pairs in `notDuplicates` (array of "idA|idB" strings) are never merged.
   */
  function findDuplicates(records, threshold = 0.92, notDuplicates = []) {
    const n = records.length;
    const parent = records.map((_, i) => i);
    const reason = new Map();
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const blocked = new Set(notDuplicates);
    const isBlocked = (a, b) => blocked.has(records[a].id + "|" + records[b].id) || blocked.has(records[b].id + "|" + records[a].id);
    const union = (a, b, why) => {
      if (isBlocked(a, b)) return;
      const ra = find(a), rb = find(b);
      if (ra !== rb) { parent[rb] = ra; reason.set(b, why); reason.set(a, reason.get(a) || why); }
    };

    const byDoi = new Map();
    const byTitle = new Map();
    records.forEach((r, i) => {
      if (r.doi) {
        if (byDoi.has(r.doi)) union(byDoi.get(r.doi), i, "same DOI");
        else byDoi.set(r.doi, i);
      }
      const nt = normTitle(r.title);
      if (nt.length > 10) {
        if (byTitle.has(nt)) {
          const j = byTitle.get(nt);
          const ya = +records[j].year, yb = +r.year;
          if (!ya || !yb || Math.abs(ya - yb) <= 1) union(j, i, "same title");
        } else byTitle.set(nt, i);
      }
    });

    // fuzzy titles within the same or adjacent year
    const grams = records.map((r) => bigrams(normTitle(r.title)));
    const byYear = new Map();
    records.forEach((r, i) => {
      const y = r.year || "?";
      if (!byYear.has(y)) byYear.set(y, []);
      byYear.get(y).push(i);
    });
    const years = [...byYear.keys()];
    for (const y of years) {
      // same year, next year, and records without a year against everything
      const near = y === "?" ? years : [y, String(+y + 1)].filter((k) => byYear.has(k));
      for (const yy of near) {
        const A = byYear.get(y), B = byYear.get(yy);
        for (let x = 0; x < A.length; x++) {
          for (let z = yy === y ? x + 1 : 0; z < B.length; z++) {
            const a = A[x], b = B[z];
            if (find(a) === find(b)) continue;
            const ga = grams[a], gb = grams[b];
            if (Math.abs(ga.size - gb.size) > 0.2 * Math.max(ga.size, gb.size)) continue;
            const s = diceSimilarity(ga, gb);
            if (s >= threshold) union(a, b, `similar title (${Math.round(s * 100)}%)`);
          }
        }
      }
    }

    const groups = new Map();
    records.forEach((_, i) => {
      const root = find(i);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(i);
    });
    const result = [];
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      members.sort((a, b) => completeness(records[b]) - completeness(records[a]) || a - b);
      const keep = members[0];
      result.push({
        keep: records[keep].id,
        remove: members.slice(1).map((i) => records[i].id),
        reason: members.slice(1).map((i) => reason.get(i) || "duplicate")[0],
      });
    }
    return result;
  }

  function applyDuplicates(records, groups) {
    const byId = new Map(records.map((r) => [r.id, r]));
    records.forEach((r) => { r.dupOf = null; r.dupReason = ""; });
    for (const g of groups) {
      for (const id of g.remove) {
        const r = byId.get(id);
        if (r) { r.dupOf = g.keep; r.dupReason = g.reason; }
      }
    }
    return records;
  }

  // ------------------------------------------------------------------ relevance ranking (TF-IDF + Rocchio)
  const STOP = new Set(("a an the and or of in on for to with by from at as is are was were be been this that these those " +
    "we our it its into using use used based study studies paper results result method methods approach can may also " +
    "between than which their there has have had not no more most such via toward towards within over under after " +
    "both each other new two three one however while during among data analysis").split(" "));

  function tokenize(text) {
    return normTitle(text).split(" ").filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w));
  }

  function buildTfidf(records) {
    const docs = records.map((r) => tokenize(r.title + " " + r.title + " " + r.abstract + " " + r.keywords.join(" ")));
    const df = new Map();
    docs.forEach((d) => new Set(d).forEach((w) => df.set(w, (df.get(w) || 0) + 1)));
    const N = docs.length;
    const vecs = docs.map((d) => {
      const tf = new Map();
      d.forEach((w) => tf.set(w, (tf.get(w) || 0) + 1));
      const v = new Map();
      let norm = 0;
      for (const [w, c] of tf) {
        const val = (1 + Math.log(c)) * Math.log((N + 1) / ((df.get(w) || 0) + 1) + 1);
        v.set(w, val);
        norm += val * val;
      }
      norm = Math.sqrt(norm) || 1;
      for (const [w, val] of v) v.set(w, val / norm);
      return v;
    });
    return vecs;
  }

  function centroid(vecs) {
    const c = new Map();
    vecs.forEach((v) => v.forEach((val, w) => c.set(w, (c.get(w) || 0) + val / vecs.length)));
    return c;
  }

  const dot = (a, b) => {
    let s = 0;
    const [small, big] = a.size < b.size ? [a, b] : [b, a];
    for (const [w, v] of small) { const u = big.get(w); if (u) s += v * u; }
    return s;
  };

  /** Build the TF-IDF index once per record set (Map id -> sparse vector) and reuse it. */
  function buildIndex(records) {
    const vecs = buildTfidf(records);
    const idx = new Map();
    records.forEach((r, i) => idx.set(r.id, vecs[i]));
    return idx;
  }

  /**
   * Score every record by similarity to included minus excluded decisions (Rocchio).
   * Falls back to keyword hits when there are no decisions yet. Returns Map id -> score.
   */
  function relevanceScores(records, includeTerms = [], excludeTerms = [], index = null) {
    const idx = index || buildIndex(records);
    const vecs = records.map((r) => idx.get(r.id) || new Map());
    const inc = [], exc = [];
    records.forEach((r, i) => {
      if (r.ta === "include") inc.push(vecs[i]);
      else if (r.ta === "exclude") exc.push(vecs[i]);
    });
    const scores = new Map();
    const incTerms = includeTerms.map(normTitle).filter(Boolean);
    const excTerms = excludeTerms.map(normTitle).filter(Boolean);
    const kw = (r) => {
      const t = " " + normTitle(r.title + " " + r.abstract) + " ";
      return incTerms.filter((k) => t.includes(" " + k + " ")).length - excTerms.filter((k) => t.includes(" " + k + " ")).length;
    };
    if (inc.length && exc.length) {
      const ci = centroid(inc), ce = centroid(exc);
      records.forEach((r, i) => scores.set(r.id, dot(vecs[i], ci) - 0.75 * dot(vecs[i], ce) + 0.02 * kw(r)));
    } else if (inc.length) {
      const ci = centroid(inc);
      records.forEach((r, i) => scores.set(r.id, dot(vecs[i], ci) + 0.02 * kw(r)));
    } else {
      records.forEach((r) => scores.set(r.id, kw(r)));
    }
    return scores;
  }

  // ------------------------------------------------------------------ PRISMA 2020 counts
  function prismaCounts(project) {
    const recs = project.records;
    const identified = {};
    recs.forEach((r) => { identified[r.source] = (identified[r.source] || 0) + 1; });
    const unique = recs.filter((r) => !r.dupOf);
    const screened = unique.length;
    const taExcluded = unique.filter((r) => r.ta === "exclude").length;
    const taPending = unique.filter((r) => r.ta === null || r.ta === "maybe").length;
    const sought = unique.filter((r) => r.ta === "include");
    const notRetrieved = sought.filter((r) => r.ft.retrieved === false).length;
    const assessed = sought.filter((r) => r.ft.retrieved !== false);
    const ftExcluded = assessed.filter((r) => r.ft.decision === "exclude");
    const reasons = {};
    ftExcluded.forEach((r) => { const k = r.ft.reason || "Reason not recorded"; reasons[k] = (reasons[k] || 0) + 1; });
    return {
      identified,
      totalIdentified: recs.length,
      duplicates: recs.length - unique.length,
      screened,
      taExcluded,
      taPending,
      sought: sought.length,
      notRetrieved,
      assessed: assessed.length,
      ftExcluded: ftExcluded.length,
      ftPending: assessed.filter((r) => !r.ft.decision).length,
      reasons,
      included: assessed.filter((r) => r.ft.decision === "include").length,
    };
  }

  // ------------------------------------------------------------------ Cohen's kappa (dual screening)
  function matchKey(r) {
    return r.doi ? "doi:" + r.doi : "t:" + normTitle(r.title);
  }

  function cohensKappa(a, b) {
    if (a.length !== b.length || !a.length) return { kappa: NaN, agreement: NaN, n: 0 };
    const cats = [...new Set([...a, ...b])];
    const n = a.length;
    let agree = 0;
    a.forEach((v, i) => { if (v === b[i]) agree++; });
    const po = agree / n;
    let pe = 0;
    for (const c of cats) pe += (a.filter((v) => v === c).length / n) * (b.filter((v) => v === c).length / n);
    const kappa = pe === 1 ? 1 : (po - pe) / (1 - pe);
    return { kappa, agreement: po, n };
  }

  function kappaLabel(k) {
    if (!isFinite(k)) return "not enough data";
    if (k < 0) return "poor";
    if (k <= 0.2) return "slight";
    if (k <= 0.4) return "fair";
    if (k <= 0.6) return "moderate";
    if (k <= 0.8) return "substantial";
    return "almost perfect";
  }

  /** Compare title/abstract decisions of two projects, matched by DOI or normalised title. */
  function compareReviewers(recordsA, recordsB) {
    const mapB = new Map();
    recordsB.filter((r) => !r.dupOf && r.ta && r.ta !== "maybe").forEach((r) => mapB.set(matchKey(r), r));
    const a = [], b = [], conflicts = [];
    recordsA.filter((r) => !r.dupOf && r.ta && r.ta !== "maybe").forEach((r) => {
      const other = mapB.get(matchKey(r));
      if (!other) return;
      a.push(r.ta); b.push(other.ta);
      if (r.ta !== other.ta) conflicts.push({ id: r.id, title: r.title, mine: r.ta, theirs: other.ta });
    });
    return { ...cohensKappa(a, b), conflicts, label: kappaLabel(cohensKappa(a, b).kappa) };
  }

  // ------------------------------------------------------------------ keyword highlighting
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function termPattern(term) {
    const t = clean(term);
    if (!t) return null;
    return t.split(" ")
      .map((w) => w.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "\\w*"))
      .join("[\\s-]+");
  }

  /** HTML-escaped text with <mark class="inc|exc"> around keyword hits. Supports phrases and trailing * wildcards. */
  function highlight(text, includeTerms = [], excludeTerms = []) {
    const s = String(text == null ? "" : text);
    const inc = includeTerms.map(termPattern).filter(Boolean);
    const exc = excludeTerms.map(termPattern).filter(Boolean);
    if (!inc.length && !exc.length) return escapeHtml(s);
    const re = new RegExp("\\b(?:(" + (inc.join("|") || "(?!)") + ")|(" + (exc.join("|") || "(?!)") + "))(?!\\w)", "gi");
    let out = "", last = 0, m;
    while ((m = re.exec(s))) {
      if (!m[0]) { re.lastIndex++; continue; }
      out += escapeHtml(s.slice(last, m.index));
      out += '<mark class="' + (m[1] !== undefined ? "inc" : "exc") + '">' + escapeHtml(m[0]) + "</mark>";
      last = m.index + m[0].length;
    }
    return out + escapeHtml(s.slice(last));
  }

  // ------------------------------------------------------------------ PRISMA 2020 flow diagram (SVG)
  function wrapText(str, maxChars) {
    const words = String(str).split(" ");
    const lines = [];
    let line = "";
    for (const w of words) {
      if ((line + " " + w).trim().length > maxChars && line) { lines.push(line); line = w; }
      else line = (line + " " + w).trim();
    }
    if (line) lines.push(line);
    return lines.length ? lines : [""];
  }

  /**
   * Build a PRISMA 2020 flow diagram (identification via databases and registers) as an SVG string.
   * opts: {studies: number of studies if different from reports, provisional: boolean}
   */
  function prismaSVG(c, opts = {}) {
    const W = 860, LX = 84, LW = 330, RX = 486, RW = 340, PAD = 12, LH = 18, GAP = 36, FONT = 13.5;
    const charsL = Math.floor((LW - 2 * PAD) / 7.1), charsR = Math.floor((RW - 2 * PAD) / 7.1);
    const box = (lines, chars) => lines.flatMap((l) => {
      const indent = " ".repeat(2 * (l.length - l.trimStart().length));
      return wrapText(l.trim(), chars - indent.length).map((x, i) => (i === 0 ? indent : indent + "  ") + x);
    });
    const pendingTA = c.taPending, pendingFT = c.ftPending;
    const dbLines = Object.entries(c.identified).map(([d, n]) => `    ${d} (n = ${n})`);
    const reasons = Object.entries(c.reasons).sort((a, b) => b[1] - a[1]).map(([r, n]) => `  ${r} (n = ${n})`);
    const studies = opts.studies != null && opts.studies !== "" ? +opts.studies : c.included;
    const rows = [
      { phase: "Identification",
        left: ["Records identified from:", `  Databases (n = ${c.totalIdentified})`, ...dbLines],
        right: ["Records removed before screening:", `  Duplicate records removed (n = ${c.duplicates})`] },
      { phase: "Screening", left: ["Records screened", `(n = ${c.screened})`],
        right: ["Records excluded", `(n = ${c.taExcluded})`, ...(pendingTA ? [`Awaiting decision (n = ${pendingTA})`] : [])] },
      { phase: "Screening", left: ["Reports sought for retrieval", `(n = ${c.sought})`],
        right: ["Reports not retrieved", `(n = ${c.notRetrieved})`] },
      { phase: "Screening", left: ["Reports assessed for eligibility", `(n = ${c.assessed})`],
        right: ["Reports excluded:", ...(reasons.length ? reasons : ["  (none)"]),
          ...(pendingFT ? [`Awaiting decision (n = ${pendingFT})`] : [])] },
      { phase: "Included", left: ["Studies included in review", `(n = ${studies})`, "Reports of included studies", `(n = ${c.included})`], right: null },
    ];
    let y = 74;
    const parts = [];
    const textBlock = (x, y0, lines, w, center) => lines.map((l, i) => {
      const tx = center ? x + w / 2 : x + PAD;
      return `<text x="${tx}" y="${y0 + PAD + 13 + i * LH}"${center ? ' text-anchor="middle"' : ""} xml:space="preserve">${escapeHtml(l)}</text>`;
    }).join("");
    const phaseSpans = {};
    rows.forEach((row) => {
      const L = box(row.left, charsL);
      const R = row.right ? box(row.right, charsR) : [];
      const h = Math.max(L.length, R.length) * LH + 2 * PAD + 2;
      const centerL = row.phase !== "Identification";
      parts.push(`<rect x="${LX}" y="${y}" width="${LW}" height="${h}" rx="4" class="bx"/>` + textBlock(LX, y, L, LW, centerL));
      if (row.right) {
        parts.push(`<rect x="${RX}" y="${y}" width="${RW}" height="${h}" rx="4" class="bx"/>` + textBlock(RX, y, R, RW, false));
        parts.push(`<line x1="${LX + LW}" y1="${y + h / 2}" x2="${RX - 2}" y2="${y + h / 2}" class="ar"/>`);
      }
      const span = phaseSpans[row.phase] || (phaseSpans[row.phase] = { top: y, bottom: 0 });
      span.bottom = y + h;
      row._y = y; row._h = h;
      y += h + GAP;
    });
    for (let i = 0; i < rows.length - 1; i++) {
      const x = LX + LW / 2;
      parts.push(`<line x1="${x}" y1="${rows[i]._y + rows[i]._h}" x2="${x}" y2="${rows[i + 1]._y - 2}" class="ar"/>`);
    }
    const phases = Object.entries(phaseSpans).map(([name, s]) => {
      const cy = (s.top + s.bottom) / 2;
      return `<rect x="20" y="${s.top}" width="40" height="${s.bottom - s.top}" rx="4" class="ph"/>` +
        `<text x="40" y="${cy}" transform="rotate(-90 40 ${cy})" text-anchor="middle" dominant-baseline="central" class="pt">${name}</text>`;
    }).join("");
    let H = y - GAP + 24;
    let foot = "";
    if (opts.provisional) {
      foot = `<text x="${W / 2}" y="${H + 4}" text-anchor="middle" class="pv">Provisional: screening is not complete.</text>`;
      H += 24;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="PRISMA 2020 flow diagram">` +
      `<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#333"/></marker>` +
      `<style>text{font-family:Arial,Helvetica,sans-serif;font-size:${FONT}px;fill:#1a1a1a}.bx{fill:#fff;stroke:#333;stroke-width:1.2}` +
      `.ar{stroke:#333;stroke-width:1.4;marker-end:url(#ah)}.ph{fill:#cfe2f3;stroke:#7fa7c9}.pt{font-weight:bold;font-size:14px}` +
      `.hd{fill:#f6e4a8;stroke:#c9a94a}.ht{font-weight:bold;font-size:15px}.pv{fill:#a33;font-style:italic}</style></defs>` +
      `<rect width="${W}" height="${H}" fill="#fff"/>` +
      `<rect x="${LX}" y="20" width="${RX + RW - LX}" height="36" rx="4" class="hd"/>` +
      `<text x="${(LX + RX + RW) / 2}" y="43" text-anchor="middle" class="ht">Identification of studies via databases and registers</text>` +
      phases + parts.join("") + foot + `</svg>`;
  }

  // ------------------------------------------------------------------ methods paragraph
  function listJoin(items) {
    if (items.length <= 1) return items.join("");
    return items.slice(0, -1).join(", ") + " and " + items[items.length - 1];
  }

  /** Draft methods text from the counts. The user should edit it to match what was actually done. */
  function methodsParagraph(c, opts = {}) {
    const dbs = Object.entries(c.identified).map(([d, n]) => `${d} (n = ${n})`);
    const thr = Math.round((opts.threshold || 0.92) * 100);
    const s = [];
    s.push(`We identified ${c.totalIdentified} records from ${listJoin(dbs) || "the searched databases"}.`);
    s.push(`Duplicates were flagged automatically in ScreenWise (same DOI, same title, or title similarity of at least ${thr}% within one publication year) and the flagged groups were checked by hand; ${c.duplicates} duplicate records were removed.`);
    let screen = `${c.screened} records were screened on title and abstract`;
    if (opts.reviewers === 2 && opts.kappa && isFinite(opts.kappa.kappa)) {
      screen += ` independently by two reviewers (agreement ${Math.round(opts.kappa.agreement * 100)}%, Cohen's κ = ${opts.kappa.kappa.toFixed(2)} on ${opts.kappa.n} records)`;
    }
    if (opts.ranking) screen += `, with records ordered by predicted relevance (TF-IDF similarity to earlier decisions); the ordering only changed the sequence, and ${c.taPending ? "screening is still in progress" : "every record was screened by a reviewer"}`;
    s.push(screen + `, and ${c.taExcluded} were excluded.`);
    s.push(`We sought ${c.sought} reports for retrieval${c.notRetrieved ? `, of which ${c.notRetrieved} could not be retrieved` : ""}.`);
    const reasons = Object.entries(c.reasons).sort((a, b) => b[1] - a[1]).map(([r, n]) => `${r.toLowerCase()}, n = ${n}`);
    s.push(`${c.assessed} full-text reports were assessed for eligibility and ${c.ftExcluded} were excluded${reasons.length ? ` (${reasons.join("; ")})` : ""}.`);
    s.push(`${c.included} reports were included in the review.`);
    if (c.taPending || c.ftPending) s.push(`[Draft: ${c.taPending + c.ftPending} records are still awaiting a decision.]`);
    return s.join(" ");
  }

  // ------------------------------------------------------------------ exports
  function toCSV(rows) {
    const esc = (v) => {
      const s = v == null ? "" : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return rows.map((r) => r.map(esc).join(",")).join("\n");
  }

  function toRIS(records) {
    return records.map((r) => [
      "TY  - JOUR",
      "TI  - " + r.title,
      ...r.authors.map((a) => "AU  - " + a),
      r.year ? "PY  - " + r.year : null,
      r.journal ? "JO  - " + r.journal : null,
      r.doi ? "DO  - " + r.doi : null,
      r.abstract ? "AB  - " + r.abstract : null,
      ...r.keywords.map((k) => "KW  - " + k),
      "ER  - ",
    ].filter(Boolean).join("\n")).join("\n\n") + "\n";
  }

  return {
    parseRIS, parseBibTeX, parsePubMed, parseCSV, parseFile, detectFormat, guessDatabase,
    normDoi, normTitle, makeRecord, findDuplicates, applyDuplicates, diceSimilarity, bigrams,
    tokenize, buildIndex, relevanceScores, prismaCounts, cohensKappa, kappaLabel, compareReviewers, matchKey,
    escapeHtml, highlight, prismaSVG, methodsParagraph, toCSV, toRIS,
  };
});
