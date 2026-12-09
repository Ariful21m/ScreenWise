# ScreenWise

**Private, browser-based screening for systematic reviews.** Import your database exports, remove duplicates, screen titles and abstracts with relevance ranking, record full-text exclusion reasons, and export a PRISMA 2020 flow diagram. No account, no server, no upload: everything runs and stays in your browser.

[![tests](https://github.com/Ariful21m/ScreenWise/actions/workflows/tests.yml/badge.svg)](https://github.com/Ariful21m/ScreenWise/actions/workflows/tests.yml)
![license](https://img.shields.io/badge/license-MIT-blue)
![dependencies](https://img.shields.io/badge/dependencies-none-brightgreen)
[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25012438.svg)](https://doi.org/10.5281/zenodo.25012438)

**Live app:** https://ariful21m.github.io/ScreenWise/  (click *Try it with demo data*)

![Title and abstract screening](docs/screenshots/3-screening.png)

## Why

A systematic review means screening hundreds or thousands of records, often by two people, and reporting every step in a PRISMA flow diagram. The common tools either charge a subscription, ask you to upload your library to a cloud service, or need a Python installation. Students and researchers in low-resource settings, and anyone handling records under a data agreement, need something that is free, works offline and keeps the data on their own machine.

ScreenWise is a single static web page. It covers the whole screening workflow from database export to PRISMA diagram, and you can host it anywhere or open it from a folder.

## Features

| Stage | What you get |
|---|---|
| **1. Import** | Reads PubMed (.nbib / MEDLINE), RIS (Scopus, Web of Science, IEEE Xplore, Embase, Zotero, EndNote, Mendeley), BibTeX and CSV exports. Detects the format and guesses the database. Review protocol with inclusion and exclusion criteria and highlight keywords. |
| **2. Duplicates** | Groups records by DOI, exact title, or fuzzy title similarity (adjustable threshold) and keeps the most complete copy. Near-duplicate groups are listed first for checking; you can split a wrong group or choose which copy to keep. |
| **3. Title and abstract** | One record at a time with keyword highlighting, keyboard shortcuts (I / E / M / U / arrows), notes, search and filters. **Most relevant first** ordering re-ranks the queue after every decision. A stopping aid shows long runs of exclusions. |
| **4. Full text** | Mark reports as not retrievable, include them, or exclude them with a reason from your own list. DOI, PubMed and Google Scholar links help find the PDF. |
| **5. PRISMA and export** | Live PRISMA 2020 flow diagram (SVG and high-resolution PNG), flagged as provisional while decisions are pending. Exports of included studies (CSV, RIS), every record with all decisions (CSV), and a draft methods paragraph. |
| **Dual screening** | Export a blank copy for a second reviewer, load their backup, and get Cohen's kappa, raw agreement and a list of conflicts to resolve. |

Your review is saved automatically in the browser (IndexedDB). *Save backup* downloads the whole review as one .json file that you can open on another computer.

## Screenshots

| Import and protocol | Duplicate review |
|---|---|
| ![Import](docs/screenshots/1-import.png) | ![Duplicates](docs/screenshots/2-duplicates.png) |
| **Full-text assessment** | **Reviewer agreement** |
| ![Full text](docs/screenshots/4-fulltext.png) | ![Agreement](docs/screenshots/6-agreement.png) |

PRISMA 2020 flow diagram generated from the demo data:

![PRISMA](docs/screenshots/5-prisma.png)

## Quick start

* **Online:** open https://ariful21m.github.io/ScreenWise/ and click *Try it with demo data*. The demo has 56 fictional records exported from three databases, with planted duplicates.
* **Offline:** download this repository and open `index.html` in Chrome, Edge or Firefox. For the most reliable storage, serve the folder locally instead:

  ```bash
  python -m http.server 8000
  # then open http://localhost:8000
  ```

## A full review, step by step

1. **Export** your search results from each database. The import page explains how for PubMed, Scopus, Web of Science and IEEE Xplore.
2. **Import** all files at once. Check that the database names are right: they appear in the PRISMA diagram. Fill in your review question, criteria and highlight keywords.
3. **Check duplicates.** Look at the near-duplicate groups at the top of the list. Use *Not a duplicate* when two different papers were grouped.
4. **Screen titles and abstracts.** Keep *Most relevant first* on. Press **I**, **E** or **M**. Use **U** to undo. Resolve every *Maybe* before moving on.
5. **Assess full texts.** Mark each report as included, excluded with a reason, or not retrievable.
6. **Report.** Download the PRISMA diagram and the exports. Edit the draft methods text so it describes exactly what you did.
7. **Second reviewer (optional).** From step 5, download *Blank copy for a second reviewer*. They open it in their own browser, screen, and send you their backup. Load it under *Agreement with a second reviewer*.

## How it works

**Parsing.** Each format has a small parser. CSV headers are mapped from Scopus, Web of Science and common generic names. DOIs are normalised (lower case, `https://doi.org/` and `doi:` prefixes removed), and titles are normalised (accents, case, punctuation and markup removed) for matching.

**Deduplication.** Records are linked when they share a DOI, when their normalised titles are identical and their years differ by at most one, or when the Dice coefficient of their title letter-pairs is at least the threshold (default 0.92) within the same or adjacent publication year. Linked records are merged with union-find. In each group the most complete record (abstract, DOI, authors, year, journal) is kept. Pairs marked *Not a duplicate* are never linked again.

**Relevance ranking.** Titles (counted twice), abstracts and keywords become log-scaled TF-IDF vectors with L2 normalisation. Each unscreened record is scored by Rocchio feedback:

```
score = cos(record, mean of included) − 0.75 · cos(record, mean of excluded) + 0.02 · keyword hits
```

Before the first include, records are ordered by keyword hits only. The ranking changes the order, never the decision: every record still needs a human decision before the review counts as complete, and the diagram stays *provisional* until then.

**PRISMA 2020 counts.** Identified = all imported records per database. Duplicates removed = records linked to a kept copy. Screened = unique records. Excluded = title and abstract exclusions. Sought = title and abstract inclusions. Not retrieved, assessed, excluded with reasons, and included follow from the full-text stage. *Maybe* and undecided records are reported as "awaiting decision" so nothing is silently dropped.

**Agreement.** Records from two reviewers are matched by DOI, or by normalised title when there is no DOI. Cohen's kappa is computed on the records both reviewers decided (Maybe left out) and labelled with the Landis and Koch scale.

## Validation

* 18 unit tests (`node --test`) cover every parser, deduplication (DOI, exact and typo duplicates, "not a duplicate" pairs, choice of kept record), ranking, PRISMA counts, Cohen's kappa against a worked example (κ = 0.40), HTML escaping, the PRISMA SVG and the methods text. CI runs them on Node 18, 20 and 22.
* Browser tests (Playwright) ran the whole workflow: import through the file picker, demo data, duplicate actions, keyboard screening with undo, full-text decisions, every export, reload persistence, dual-reviewer kappa, a phone-sized layout, and no console errors.
* On the demo data, relevance ordering presented all 24 relevant records within the first 25 of 56 decisions. The demo is synthetic and much easier than real searches, so treat this as a sanity check, not a benchmark.

## Limitations

* The review lives in one browser profile. Clearing site data deletes it, so save backups.
* The PRISMA diagram covers identification via databases and registers. Records found by other methods (citation searching, websites) are not modelled yet.
* Ranking is a transparent linear model, not a trained classifier. It speeds up finding relevant records but should not be used to stop screening early unless your protocol defines a stopping rule.
* Very large imports (tens of thousands of records) work but deduplication and ranking slow down.
* Full-text PDFs are not stored. ScreenWise records decisions, not files.

## Project structure

```
index.html            the app (one page, five stages)
css/styles.css        styles, light and dark mode
js/core.js            parsers, deduplication, ranking, PRISMA, kappa, exports (no DOM, unit-tested)
js/app.js             state, storage (IndexedDB) and interface
js/sample-data.js     fictional demo exports (loaded only when you click the demo button)
samples/              the same demo exports as files, plus the ground truth used by the tests
tests/core.test.js    unit tests (node --test)
tools/make_sample_data.py   regenerates the demo data
```

There are no dependencies and no build step.

## Development

```bash
npm test                          # or: node --test tests/core.test.js
python tools/make_sample_data.py  # regenerate demo data
python -m http.server 8000        # run locally
```

## Cite

If ScreenWise helped your review, please cite it (see `CITATION.cff`) and report the version you used:

> Islam, A. (2026). *ScreenWise: private, browser-based screening for systematic reviews* (Version 1.0.0) [Computer software]. Zenodo. https://doi.org/10.5281/zenodo.25012438

The DOI always resolves to the latest version; each release also has its own DOI on Zenodo.

PRISMA 2020 template: Page MJ, McKenzie JE, Bossuyt PM, et al. The PRISMA 2020 statement: an updated guideline for reporting systematic reviews. *BMJ* 2021;372:n71.

## Licence

MIT © 2026 Ariful Islam
