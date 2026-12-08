# EXORCELL

<p align="center">
  <img src="assets/exorcell-readme-banner.svg" alt="EXORCELL — Kiroween 2026 Frankenstein category; spreadsheet integrity and forensics" width="600" />
</p>

**Finds the spreadsheet errors that change conclusions — a range that stops short, a formula that breaks its pattern, rows lost at a format limit — entirely inside your browser, with zero network requests after the page loads.**

**Designer & individual project owner: Raed Alhamdan.** EXORCELL is an individually owned project, not a team-owned project. How it was developed, and which tools assisted, is described in [How it was built](#how-it-was-built).

**Live app:** https://brah4614-lab.github.io/EXORCELL/ · **Demo video:** [YouTube project video](https://youtu.be/RH8ho4MUF5w) · **Live version:** 1.1.0 (deployed from `main` on 2026-12-07) · **License:** MIT · Built for Kiroween 2026 (Frankenstein category)

## The engineering effort

EXORCELL's engineering contribution is the integration: it brings several technologies that usually solve separate problems into one **privacy-first spreadsheet forensics workflow**. That combination is the reason the project fits the **Frankenstein** category.

- **Spreadsheet parsing:** SheetJS reads supported XLSX and legacy XLS workbooks.
- **File forensics before parsing:** custom ZIP/OOXML and CFB/BIFF structural checks inspect untrusted workbook containers before they reach the spreadsheet parser.
- **Formula reasoning:** a purpose-built evaluator handles the documented Excel formula subset and calculates before/after values for proposed fixes.
- **Compiler-style analysis:** R1C1 formula-pattern comparison identifies formulas that break the structure of their neighbouring cells.
- **Record-level verification:** key-multiset comparison against an optional same-scope CSV helps distinguish genuine row-limit truncation from an ordinary short dataset.
- **Private browser execution:** a Web Worker, strict Content-Security-Policy and network guards keep workbook analysis in the browser rather than sending confidential files to a service.

The result is one local workflow that can inspect workbook structure, reason about formulas, compare records and preview non-destructive fixes—without uploading the workbook.

### Evidence and scale

- **Formal design:** **17 correctness properties** define key behavioural guarantees; the product contains **3 specialised detectors**—Range Ghost, Imposter Cell and Truncation Wraith.
- **Synthetic detector evaluation:** **200 generated workbooks**, comprising **50 clean workbooks** and **290 planted defects**. On the benchmark's scored expectations, the detectors achieved **100% precision and 100% recall**, with **zero findings across the 50 clean workbooks**. Ten planted Imposter expectations that no longer satisfied the specified majority-pattern rule after planting were excluded from scoring, not counted as passes. [Benchmark method and results](docs/benchmark-results.md)
- **Defensive file handling:** a mixed **771-file XLS/XLSX corpus** passed through the preflight, parser and model pipeline: **623 accepted** and **148 rejected or failed closed**—82 invalid archives, 10 resource-limit cases, 55 unsupported files and 1 parse failure. The corpus deliberately mixes malformed, fuzz, encrypted, unsupported and stress examples; these figures are **not** a real-world Excel compatibility rate. [Corpus run](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47850600951)
- **Large-sheet probe:** a synthetic worksheet containing **300,020 non-empty cells** was modelled in **335 ms** and analysed by the detectors in **246 ms** on a Linux Node.js runner. This is a server-side Node benchmark, not a browser or mobile performance claim. [Benchmark details](docs/benchmark-results.md)
- **Owner-device acceptance:** on **one physical phone**, the owner tested small XLSX and XLS/BIFF8 workbooks with **two planted issues in each**. Both imports, detections and non-destructive fix previews succeeded; evaluator calibration was **100% across 19 checked cells**. This is targeted acceptance evidence, not broad device certification. [Device acceptance record](docs/owner-device-acceptance-2026-12-07.md)
- **Release verification:** the accepted release passed Linux CI verification and browser/parser smoke tests on **Windows** and **macOS Intel**. Apple Silicon and broad mobile-device certification are not claimed. [CI run](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47952522649)

The [Kiro development account](#how-we-used-kiro) explains how the specification, steering, CLI workflow and development hooks supported this engineering work. The [release status](docs/STATUS-2026-12-08.md) records the accepted 1.1.0 baseline and remaining verification boundaries.

## The problem

Two well-known spreadsheet incidents show how small structural errors become big ones:

- **Reinhart–Rogoff (2013).** In the working spreadsheet behind an influential austerity paper, a range error excluded five countries from an average. It was one of several issues found in the critique by Herndon, Ash and Pollin.
- **Public Health England (2020).** 15,841 COVID-19 cases were left out of reported daily figures. PHE said files exceeded the maximum size its process could load; press reports linked this to the old XLS format's 65,536-row limit.

Both errors were silent: the workbooks opened, the totals computed, nothing looked wrong.

## What EXORCELL does

**Live capability (1.1.0):** open your own `.xlsx` or `.xls` workbook with the file picker or drag-and-drop. Import and analysis run locally in a browser worker; the file is not sent to a server. Files are limited to 25 MiB. The supported legacy XLS subset is BIFF5/BIFF8; encrypted files, VBA/macros, `.xlsb` and other unsupported formats are rejected. The live application now supports direct browser-local `.xlsx` and `.xls` import alongside the illustrative replicas. Two illustrative replicas remain available for exploring the detectors without supplying a file:

| Detector | Finds | Example |
|---|---|---|
| **Range Ghost** | An aggregate (`SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT`, …) whose range stops short of, or starts after, the contiguous data block its siblings cover. Shows the suggested range and the **before/after value** using its own formula evaluator. | `=AVERAGE(L30:L44)` beside siblings covering rows 30–49 |
| **Imposter Cell** | A formula whose copied (R1C1) pattern differs from the ≥ 2/3 majority of its run, or a typed number sitting inside a run of formulas. | `=A7*B8` in a column of `=An*Bn` |
| **Truncation Wraith** | Data ending exactly at a format's row limit (65,536 for XLS, 1,048,576 for XLSX). With an optional source CSV and key columns it counts the missing records and infers the cause. `CONFIRMED` only with matching keys and your same-scope confirmation. | 65,535 data rows in an XLS, 15,841 more in the source |

Each finding explains itself, links to the cells, and offers a **non-destructive fix preview**: the fix is applied to a copy-on-write overlay, the detector re-runs, and you see the before/after values. The original workbook is never modified. Findings export as JSON or Markdown, generated in the browser.

Two **illustrative replicas** — generated by EXORCELL's own code, not the original files — let you see both historical error types in one click.

## Privacy and security

- **Local only.** No backend, no upload, no telemetry, no analytics. Workbook content is never written to `localStorage`, IndexedDB or cookies.
- **Enforced, not promised.** The production page ships this Content-Security-Policy. `connect-src 'none'` blocks outbound connections from scripts (fetch, XHR, WebSocket, EventSource); the other directives limit scripts, styles, fonts and images to the page's own origin and the worker to `blob:`:
  `default-src 'self'; connect-src 'none'; script-src 'self'; worker-src blob:; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'`
  The Playwright flows fail on any network request after the app is ready, on any CSP violation and on any inline style. One deliberate exception: the forced worker-failure test (flow g) expects and records the two `worker-src data` reports produced when the CSP blocks Vite's `data:` worker fallback, and fails on any other violation (decision D-08 in `docs/spec-changelog.md`).
- **Local workbook ingestion (1.1.0).** The application enables `.xlsx` and BIFF5/BIFF8 `.xls` imports through a file picker and drag-and-drop. `File.arrayBuffer()` transfers bytes to the same-origin Web Worker; files are not uploaded, persisted in browser storage or sent over the network. The application caps files at 25 MiB.
- **Pre-parser protections.** Before SheetJS reads a user file, K5 validates ZIP/OOXML or CFB/BIFF structure, package relationships and content types, XML/parser-differential cases, formula and metadata expansion, range-driven allocations, and bounded resource budgets. Integrity failures, unsupported formats and limit violations fail closed. See [K5 security evidence, especially §23](docs/k5-security-evidence.md#23-user-workbook-import-acceptance--2026-12-07).
- **Compatibility evidence.** The pinned Apache POI spreadsheet corpus contains 771 `.xls`/`.xlsx` cases: **623 accepted** through preflight + SheetJS + model; **148 rejected** (82 invalid-archive, 10 resource-limit, 55 unsupported-file and 1 parse-failure). The unsupported cases include **49 legacy XLS files with the `_VBA_PROJECT_CUR` VBA storage**, one BIFF macro/VBA sheet, and five other unsupported/non-Excel containers. These macro projects now fail in CFB preflight before SheetJS. The corpus includes fuzz, malformed, encrypted, unsupported and resource-stress examples; this ratio is not a general estimate of Excel-file compatibility. Some conservative XML and legacy-record checks can reject unusual files.
- **Resource envelope.** Linux browser-process probes reached +82 MiB (Chromium), +109 MiB (Firefox) and +178 MiB (WebKit) for a 99,960-cell XLSX stress fixture; the maximum 262,144-cell XLS fixture reached +194 / +202 / +275 MiB respectively. These are aggregate process measurements at test ceilings, not ordinary-file estimates or mobile guarantees. See the [owner-device acceptance record](docs/owner-device-acceptance-2026-12-07.md); one phone smoke test passed, but large-file and low-memory mobile behaviour remains unmeasured.
- **Audit limits.** This is an internal source review plus automated CI/CodeQL evidence, not a third-party penetration test or security certification. `npm audit` reports 0 vulnerabilities in its npm inventory; SheetJS is resolved from its official CDN tarball and is not included in that inventory. The pinned 0.20.3 release is newer than the fixed-version thresholds in the two published SheetJS CE advisories.
- **Analysis runs in a Web Worker** embedded in the bundle (`blob:`), and can be cancelled.

## Supported subset and limits

- **Formula subset exercised by the built-in replicas:** numbers, text, booleans, references and ranges (including same-workbook sheet references), `+ - * / ^ & %`, comparisons, `SUM AVERAGE MIN MAX COUNT COUNTA IF IFERROR ROUND ABS AND OR NOT`. `ROUND` uses an exact BigInt decimal algorithm (half away from zero, like Excel). Anything else (other functions, defined names, external links, array formulas, whole-column references) is marked **Unsupported** and never guessed. These same restrictions apply to user-supplied workbooks.
- **Calibration:** EXORCELL recomputes formulas and compares with the values Excel cached in the file. Sheets below 99 % agreement are labelled low confidence.
- **Limits in 1.1.0:** direct `.xlsx`/`.xls` imports are designed for files up to 25 MiB. XLSX preflight caps ZIP archives at 10,000 entries; XML-scanned parts at 8 MiB each / 32 MiB aggregate; worksheet XML elements at 600,000 per part / 1,000,000 aggregate; worksheet cell elements at 100,000; row index at 100,000; columns at 16,384; dense-array footprint at 1,000,000 slots; hyperlink-covered cells at 100,000; merged ranges at 100,000; array-formula ranges × cells at 25,000,000 per worksheet; and threaded-comment people at 10,000 records. Legacy XLS/BIFF caps 50 sheets, 262,144 worksheet cell records, 335,536 row/dense metadata slots, 100,000 shared strings, 350,000 BIFF records, 100,000 hyperlink-covered cells, 100,000 merged ranges, 25,000,000 array-formula × formula-cell steps per substream, 262,144 PtgExtraArray elements, 100,000 PtgExtraMem ranges, 100,000 EXTERNSHEET XTI entries, 50,000 XFExt records / 100,000 extension properties, a 1 MiB direct-root CompObj stream, 8,000,000 formula token bytes and 4,000,000 rendered formula characters per workbook. BIFF CONTINUE runs are capped at 1 MiB per worksheet / 8 MiB in workbook globals. Summary property sets are capped at 1,000 properties per section and 4 MiB per stream; row/column coordinates are checked against legacy grid bounds. Stage B still caps 50 sheets / 2,000,000 non-empty cells; formulas are capped at 8,192 characters / 64 levels. Source CSV is limited to 50 MB, 250,000 rows, 256 columns per row, 2,000,000 field cells and 1 MiB per field. These are parser/resource limits, not a promise that every workbook within them has a universal maximum memory cost.
- Not supported: macros, pivot tables, charts, password-protected files, `.xlsb`, `.ods`.

## Accuracy (synthetic planted-bug benchmark)

`npm run bench` generates 200 seeded workbooks (50 clean, 150 with 1–3 planted bugs) and scores the three detectors by exact detector + sheet + cell match:

| Detector | TP | FP | FN | Precision | Recall |
|---|---:|---:|---:|---:|---:|
| Range Ghost | 101 | 0 | 0 | 100.0% | 100.0% |
| Imposter Cell | 211 | 0 | 0 | 100.0% | 100.0% |
| Truncation Wraith | 64 | 0 | 0 | 100.0% | 100.0% |

The counts are per detector, not per planted bug: a shortened total in a totals row is expected from both Range Ghost and Imposter Cell (it also breaks the row's copied pattern), so the 376 true positives come from 290 planted bugs. Clean workbooks with any finding: 0 of 50. **This is a synthetic benchmark:** the same generator plants the bugs, so it measures the detectors against known synthetic errors, not real-world accuracy. Ten Imposter expectations that no longer satisfy the documented majority rule after planting are excluded from the table and reported separately; they are not counted as passes. The benchmark was rerun in CI on 2026-12-05 (seed 20261203, Node v24.22.3); the measured 300,020-cell sheet took 335 ms to model and 246 ms to analyze on the CI runner. This is not a browser measurement. Full method and limitations: [`docs/benchmark-results.md`](docs/benchmark-results.md).

## Run it

Requirements: Node.js 22.12+ or 24.x, npm 10+.

```sh
npm ci              # SheetJS 0.20.3 comes from the official tarball pinned (with SHA-512) in package-lock.json
npm run dev         # development server (no CSP in dev mode; it needs a WebSocket for HMR)
npm run build       # typecheck + production build to dist/ (injects the CSP)
npm test            # unit and property-based tests (Vitest + fast-check)
npm run test:e2e    # Playwright against the production build (vite preview)
npm run bench       # synthetic benchmark -> docs/benchmark-results.md
```

## How it is tested

- **Property-based tests** (fast-check, fixed seed) for the correctness properties in the spec: A1 round trip, pattern invariance under fill-copy, Range Ghost (no false alarm on full coverage; planted shortfall found; totals are not data), Imposter Cell (exactly the deviant; sparse formulas raise nothing), truncation comparison, evaluator vs reference, non-mutation, determinism, fix removes its finding, no network, Unsupported propagation, guards before parsing, worker lifecycle, and `IF`/`IFERROR`/`ROUND` against an independent BigInt oracle over all finite doubles.
- **Production release and deployment (2026-12-07; main commit `7f13cce54ece4fe88527e1bf70295f47971fd781`):** GitHub Pages run [47861594283](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47861594283) passed dependency installation, unit/property tests, typecheck and production build, Playwright end-to-end acceptance, the network/CSP guard, Pages artifact upload and deployment. The published app is [EXORCELL 1.1.0](https://brah4614-lab.github.io/EXORCELL/).
- **CodeQL:** analysis passed on the merged main commit in [run 47861594107](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47861594107). Workflow success is not proof that the repository alert inventory is empty; that inventory has not been independently audited.
- **Cross-platform smoke:** Linux verification and Windows browser/parser smoke passed, and the explicit macOS Intel runner passed all browser/parser smoke steps in [CI run 47943885104](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47943885104). The macOS job used `macos-15-intel` (job `147065938177`). This verifies the macOS Intel runner, not Apple Silicon; no Apple Silicon coverage is claimed.
- **Pinned Apache POI corpus:** [run 47850600951](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47850600951) exercised 771 files: **623 accepted, 148 rejected** (82 invalid-archive, 10 resource-limit, 55 unsupported-file, 1 parse-failure). This is a mixed compatibility/fuzz/stress corpus, not an estimate of ordinary Excel-file compatibility. Rejections include 49 legacy VBA projects, one macro/VBA sheet, and other unsupported/non-Excel files.
- **Dependency audit:** npm audit found 0 vulnerabilities in the npm inventory. SheetJS CE 0.20.3 is supplied by a SHA-512-pinned official CDN tarball outside that inventory and checked separately against vendor advisories.
- **Owner-device smoke test (2026-12-07):** the owner imported the generated XLSX and XLS fixtures on one physical phone; both formats detected the planted E6 and E10 issues, both fix previews worked, calibration was 100% for the tested sheets, invalid workbook bytes were visibly rejected, and JSON reports were downloaded and inspected. The XLS Range Ghost confidence was MEDIUM because that fixture had no parallel aggregate formula; detection still succeeded. This is a targeted device smoke test, not a broad mobile/performance certification. Markdown export and oversized-file rejection were not manually tested on the phone. Full evidence: [owner-device acceptance record](docs/owner-device-acceptance-2026-12-07.md). Current continuation point: [project status 2026-12-08](docs/STATUS-2026-12-08.md).
- **Additional closeout hardening:** the PHE replica now avoids a redundant 81k-row record array, retains only the three fields used by the truncation proof, validates the CSV key-prefix boundary, and runs the generated XLS through CFB/BIFF preflight. `WorkerClient` now recovers from synchronous `postMessage`/structured-clone and init-send exceptions instead of leaving the UI stuck in `busy`; regression tests cover recovery and a subsequent successful request. Markdown exports choose code delimiters longer than workbook-derived backtick runs. The package and lockfile version now match the UI's `1.1.0` application version.
- **Remaining verification boundary:** broader mobile/low-memory performance remains unmeasured; no independent third-party penetration-test or certification is recorded. CodeQL workflow success is not proof of an empty alert inventory, and the repository's full code-scanning alert list has not been independently audited. Linux is the only environment where browser-process memory was sampled. Windows and macOS Intel smoke passed, but neither provides equivalent browser-process memory telemetry or Apple Silicon coverage.
- **Browser flows** (Playwright, production build): the built-in replicas, real `.xlsx` and `.xls` imports, malformed-file rejection, source-CSV comparison, fix preview, exports, cancellation, worker recovery and keyboard access are tested. Network silence after ready, CSP, inline-style rules and an initial-load asset audit (one inlined `blob:` worker; no external worker or WASM fetch) are covered. The worker start-up failure flow allows only the two expected `worker-src data` reports.
- CI (GitHub Actions, using signed Node 24 action releases pinned to full commit SHAs) runs install, typecheck, tests, build, the network/CSP guard, worksheet-boundary memory probe, Playwright and `npm audit` on every push.

## How it was built

- **Specification first, in Kiro.** The owner wrote the requirements (EARS), design (with 17 correctness properties) and task plan as a Kiro spec, with steering files for the tech rules and evaluator semantics: [`.kiro/`](.kiro/). Kiro produced the Task 1 scaffold, the CSP build plugin, the four hooks (tests and benchmark on save, network/CSP guard, dependency-docs reminder) and the guard script — see [`docs/kiro-usage.md`](docs/kiro-usage.md).
- **Implementation by an AI coding agent.** The MVP code on top of that scaffold (detectors, evaluator, Stage-A gate, worker, UI, tests, benchmark) was written by Claude (Anthropic) under the owner's direction, following the Kiro spec task by task. This split is recorded in `docs/kiro-usage.md`. Deviations found while implementing are in [`docs/spec-changelog.md`](docs/spec-changelog.md).
- Historical claims and their sources: [`docs/sources.md`](docs/sources.md). Dependencies and licenses: [`docs/dependencies.md`](docs/dependencies.md).

## How we used Kiro

Kiro was used as a real development workflow, not only listed as a technology. The project used **Kiro CLI V3 in GitHub Codespaces** and a structured Kiro specification:

- **Spec-driven planning:** the project requirements, architecture/design, 17 correctness properties and task plan were organised under `.kiro/specs/exorcell-mvp/`, supported by project-specific steering files in `.kiro/steering/`.
- **Initial engineering foundation:** Kiro was used for the initial project scaffold and development tooling, including the pinned toolchain, Vite Content-Security-Policy build integration, the network/CSP guard script and four workspace hooks for tests, benchmarks, security-guard checks and dependency-documentation reminders.
- **Focused engineering sessions:** the recorded Kiro CLI sessions covered evaluator-semantics conformance tests, WCAG AA colour-contrast tests, task/hook evidence review and numeric-boundary analysis. Their exact scope and outcomes are preserved in the usage log.
- **Transparent attribution:** Kiro did not author every part of the application. The application implementation was produced with Claude as the coding assistant under the owner's direction, following the Kiro specification. The project records this division of work explicitly.

The [Kiro usage log](docs/kiro-usage.md) contains the dated session records, branches, commands, test outcomes and limitations. It distinguishes observed execution from hooks or checks whose execution could not be directly confirmed.

## Demo video

Owner-provided project video: [EXORCELL: catching the spreadsheet errors that change conclusions (Kiroween 2026)](https://youtu.be/RH8ho4MUF5w).

## Sources

- Herndon, T., Ash, M., Pollin, R. (2013). *Does High Public Debt Consistently Stifle Economic Growth? A Critique of Reinhart and Rogoff.* PERI Working Paper 322. Published in *Cambridge Journal of Economics* 38(2), 2014.
- Public Health England, *PHE statement on delayed reporting of COVID-19 cases*, 4–5 October 2020.

The replicas are illustrative and generated by EXORCELL's code; they are not the original files.

## License

MIT — see [`LICENSE`](LICENSE).
