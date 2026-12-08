// Run with: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const SW = require("../js/core.js");

const S = (f) => fs.readFileSync(path.join(__dirname, "..", "samples", f), "utf8");
const truth = JSON.parse(S("truth.json"));

test("parses PubMed MEDLINE export", () => {
  const { format, database, records } = SW.parseFile(S("pubmed-demo.nbib"), "pubmed-demo.nbib");
  assert.equal(format, "pubmed");
  assert.equal(database, "PubMed");
  assert.equal(records.length, truth.pubmed);
  const r = records[0];
  assert.ok(r.title.length > 20 && r.abstract.length > 50);
  assert.match(r.doi, /^10\.5555\//);
  assert.ok(r.authors.length >= 2 && r.year.length === 4 && r.pmid);
});

test("parses Scopus CSV export, including doi.org URLs and quoted fields", () => {
  const { format, database, records } = SW.parseFile(S("scopus-demo.csv"), "scopus-demo.csv");
  assert.equal(format, "csv");
  assert.equal(database, "Scopus");
  assert.equal(records.length, truth.scopus);
  assert.ok(records.every((r) => r.doi.startsWith("10.5555/")));
  assert.ok(records.every((r) => r.keywords.length >= 1));
});

test("parses RIS export", () => {
  const { format, records } = SW.parseFile(S("ieee-demo.ris"), "ieee-demo.ris", "IEEE Xplore");
  assert.equal(format, "ris");
  assert.equal(records.length, truth.ieee);
  assert.equal(records[0].source, "IEEE Xplore");
});

test("parses BibTeX with nested braces and 'and'-separated authors", () => {
  const bib = `@article{key1,
    title = {A {Vision} Transformer for {MRI}},
    author = {Rahman, Ariful and Chen, Li},
    year = 2024,
    journal = "Demo Journal",
    doi = {https://doi.org/10.5555/ABC.1},
    abstract = {Short abstract with a comma, inside.}
  }
  @comment{ignored}
  @inproceedings{key2, title={Second paper}, booktitle={Proc. Demo}, year={2023}}`;
  const recs = SW.parseBibTeX(bib, "Manual");
  assert.equal(recs.length, 2);
  assert.equal(recs[0].title, "A Vision Transformer for MRI");
  assert.deepEqual(recs[0].authors, ["Rahman, Ariful", "Chen, Li"]);
  assert.equal(recs[0].doi, "10.5555/abc.1");
  assert.equal(recs[0].abstract, "Short abstract with a comma, inside.");
  assert.equal(recs[1].journal, "Proc. Demo");
});

test("CSV parser handles tabs, semicolons and embedded newlines", () => {
  const tsv = 'TI\tPY\tDI\n"Multi\nline title"\t2022\t10.5555/x\n';
  const r1 = SW.parseCSV(tsv, "WoS");
  assert.equal(r1.length, 1);
  assert.equal(r1[0].title, "Multi line title");
  const semi = "Title;Year\nPaper one;2021\n";
  assert.equal(SW.parseCSV(semi, "X")[0].year, "2021");
  assert.throws(() => SW.parseCSV("Name,Year\nx,2020\n", "X"), /Title/);
});

function loadAll() {
  return [
    ...SW.parseFile(S("pubmed-demo.nbib"), "pubmed-demo.nbib").records,
    ...SW.parseFile(S("scopus-demo.csv"), "scopus-demo.csv").records,
    ...SW.parseFile(S("ieee-demo.ris"), "ieee-demo.ris", "IEEE Xplore").records,
  ];
}

test("deduplication finds exactly the known duplicates, including DOI-less typo copies", () => {
  const recs = loadAll();
  assert.equal(recs.length, truth.total);
  const groups = SW.findDuplicates(recs);
  const removed = groups.reduce((s, g) => s + g.remove.length, 0);
  assert.equal(removed, truth.total - truth.unique_records);
  const reasons = groups.map((g) => g.reason);
  assert.ok(reasons.some((r) => r.startsWith("similar title")), "fuzzy matches expected");
  SW.applyDuplicates(recs, groups);
  assert.equal(recs.filter((r) => !r.dupOf).length, truth.unique_records);
});

test("kept record is the most complete one", () => {
  const a = SW.makeRecord({ title: "Same paper title here", year: "2024" }, "A");
  const b = SW.makeRecord({ title: "Same paper title here.", year: "2024", abstract: "Has abstract", doi: "10.5555/z" }, "B");
  const [g] = SW.findDuplicates([a, b]);
  assert.equal(g.keep, b.id);
});

test("'not duplicates' pairs are respected", () => {
  const a = SW.makeRecord({ title: "Reply to: deep learning for glaucoma", year: "2024" }, "A");
  const b = SW.makeRecord({ title: "Reply to: deep learning for glaucoma", year: "2024" }, "B");
  assert.equal(SW.findDuplicates([a, b]).length, 1);
  assert.equal(SW.findDuplicates([a, b], 0.92, [a.id + "|" + b.id]).length, 0);
});

test("different papers with similar wording are not merged", () => {
  const a = SW.makeRecord({ title: "Vision transformer for early detection of glaucoma from OCT", year: "2024" }, "A");
  const b = SW.makeRecord({ title: "Vision transformer for early detection of melanoma from dermoscopy", year: "2024" }, "B");
  assert.equal(SW.findDuplicates([a, b]).length, 0);
});

test("relevance ranking puts relevant records first after a few decisions", () => {
  const recs = loadAll();
  SW.applyDuplicates(recs, SW.findDuplicates(recs));
  const uniq = recs.filter((r) => !r.dupOf);
  const isRel = (r) => r.keywords.includes("vision transformer");
  // simulate 3 includes and 3 excludes
  uniq.filter(isRel).slice(0, 3).forEach((r) => (r.ta = "include"));
  uniq.filter((r) => !isRel(r)).slice(0, 3).forEach((r) => (r.ta = "exclude"));
  const scores = SW.relevanceScores(uniq);
  const rest = uniq.filter((r) => !r.ta).sort((a, b) => scores.get(b.id) - scores.get(a.id));
  const nRel = rest.filter(isRel).length;
  const topHits = rest.slice(0, nRel).filter(isRel).length;
  assert.ok(topHits / nRel >= 0.8, `precision in top-${nRel}: ${topHits / nRel}`);
});

test("PRISMA counts follow the 2020 flow", () => {
  const recs = loadAll();
  SW.applyDuplicates(recs, SW.findDuplicates(recs));
  const uniq = recs.filter((r) => !r.dupOf);
  uniq.forEach((r, i) => { r.ta = i < 20 ? "include" : "exclude"; });
  uniq.slice(0, 2).forEach((r) => (r.ft.retrieved = false));
  uniq.slice(2, 6).forEach((r) => { r.ft.retrieved = true; r.ft.decision = "exclude"; r.ft.reason = "Wrong population"; });
  uniq.slice(6, 20).forEach((r) => { r.ft.retrieved = true; r.ft.decision = "include"; });
  const c = SW.prismaCounts({ records: recs });
  assert.equal(c.totalIdentified, truth.total);
  assert.equal(c.duplicates, truth.total - truth.unique_records);
  assert.equal(c.screened, truth.unique_records);
  assert.equal(c.taExcluded, truth.unique_records - 20);
  assert.equal(c.sought, 20);
  assert.equal(c.notRetrieved, 2);
  assert.equal(c.assessed, 18);
  assert.equal(c.ftExcluded, 4);
  assert.deepEqual(c.reasons, { "Wrong population": 4 });
  assert.equal(c.included, 14);
  assert.equal(c.identified.PubMed, truth.pubmed);
});

test("Cohen's kappa matches a textbook example", () => {
  // 50 items: both yes 20, both no 15, A yes/B no 5, A no/B yes 10 -> po 0.7, pe 0.5, kappa 0.4
  const a = [], b = [];
  const add = (x, y, n) => { for (let i = 0; i < n; i++) { a.push(x); b.push(y); } };
  add("include", "include", 20); add("exclude", "exclude", 15); add("include", "exclude", 5); add("exclude", "include", 10);
  const k = SW.cohensKappa(a, b);
  assert.ok(Math.abs(k.agreement - 0.7) < 1e-9);
  assert.ok(Math.abs(k.kappa - 0.4) < 1e-9);
  assert.equal(SW.kappaLabel(k.kappa), "fair");
});

test("compareReviewers matches by DOI across separately imported projects", () => {
  const A = loadAll(), B = loadAll();
  [A, B].forEach((recs) => SW.applyDuplicates(recs, SW.findDuplicates(recs)));
  const ua = A.filter((r) => !r.dupOf), ub = B.filter((r) => !r.dupOf);
  ua.forEach((r) => (r.ta = r.keywords.includes("vision transformer") ? "include" : "exclude"));
  ub.forEach((r) => (r.ta = r.keywords.includes("vision transformer") ? "include" : "exclude"));
  ub[0].ta = ub[0].ta === "include" ? "exclude" : "include";
  const res = SW.compareReviewers(A, B);
  assert.equal(res.n, truth.unique_records);
  assert.equal(res.conflicts.length, 1);
  assert.ok(res.kappa > 0.9);
});

test("exports round-trip through RIS", () => {
  const recs = loadAll().slice(0, 5);
  const back = SW.parseRIS(SW.toRIS(recs), "Export");
  assert.equal(back.length, 5);
  assert.equal(back[0].title, recs[0].title);
  assert.equal(back[0].doi, recs[0].doi);
  const csv = SW.toCSV([["a", 'b"c', "d,e"]]);
  assert.equal(csv, 'a,"b""c","d,e"');
});

test("relevance scores are identical with a prebuilt index", () => {
  const recs = loadAll().slice(0, 30);
  recs[0].ta = "include"; recs[1].ta = "exclude";
  const a = SW.relevanceScores(recs, ["vision transformer"], []);
  const b = SW.relevanceScores(recs, ["vision transformer"], [], SW.buildIndex(recs));
  for (const r of recs) assert.ok(Math.abs(a.get(r.id) - b.get(r.id)) < 1e-12);
});

test("highlight escapes HTML and marks phrases, hyphens and wildcards", () => {
  const h = SW.highlight("Vision-transformers beat <script> CNNs in mice", ["vision transformer*", "cnn*"], ["mice"]);
  assert.equal(h, '<mark class="inc">Vision-transformers</mark> beat &lt;script&gt; <mark class="inc">CNNs</mark> in <mark class="exc">mice</mark>');
  assert.equal(SW.highlight("a < b", [], []), "a &lt; b");
  assert.equal(SW.highlight("transformation", ["transform"], []), "transformation", "whole words only");
});

test("PRISMA SVG contains every count and flags provisional diagrams", () => {
  const recs = loadAll();
  SW.applyDuplicates(recs, SW.findDuplicates(recs));
  const uniq = recs.filter((r) => !r.dupOf);
  uniq.slice(0, 10).forEach((r) => (r.ta = "include"));
  uniq.slice(10, 40).forEach((r) => (r.ta = "exclude"));
  uniq.slice(0, 3).forEach((r) => { r.ft.retrieved = true; r.ft.decision = "exclude"; r.ft.reason = "Wrong outcome & more"; });
  uniq.slice(3, 10).forEach((r) => { r.ft.retrieved = true; r.ft.decision = "include"; });
  const c = SW.prismaCounts({ records: recs });
  const svg = SW.prismaSVG(c, { provisional: c.taPending > 0 });
  assert.match(svg, /^<svg[^>]+viewBox/);
  for (const s of [`Databases (n = ${truth.total})`, `Duplicate records removed (n = ${c.duplicates})`,
    `(n = ${truth.unique_records})`, "Wrong outcome &amp; more (n = 3)", "Reports of included studies", "Provisional"]) {
    assert.ok(svg.includes(s), "missing: " + s);
  }
  assert.ok(!SW.prismaSVG(c, { provisional: false }).includes("Provisional"));
  assert.ok(SW.prismaSVG(c, { studies: 5 }).includes("Studies included in review"));
});

test("methods paragraph reports counts, reasons and pending work honestly", () => {
  const c = { identified: { PubMed: 10, Scopus: 5 }, totalIdentified: 15, duplicates: 3, screened: 12, taExcluded: 8,
    taPending: 0, sought: 4, notRetrieved: 1, assessed: 3, ftExcluded: 1, ftPending: 0, reasons: { "Wrong population": 1 }, included: 2 };
  const t = SW.methodsParagraph(c, { threshold: 0.9, ranking: true });
  assert.match(t, /PubMed \(n = 10\) and Scopus \(n = 5\)/);
  assert.match(t, /at least 90%/);
  assert.match(t, /every record was screened by a reviewer/);
  assert.match(t, /wrong population, n = 1/);
  assert.doesNotMatch(t, /Draft/);
  const t2 = SW.methodsParagraph({ ...c, taPending: 2 }, { ranking: true, reviewers: 2, kappa: { kappa: 0.71, agreement: 0.9, n: 40 } });
  assert.match(t2, /still in progress/);
  assert.match(t2, /κ = 0\.71 on 40 records/);
  assert.match(t2, /\[Draft: 2 records/);
});
