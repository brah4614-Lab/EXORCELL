# Implementation Plan: EXORCELL MVP

**Revision:** r2.7 (2026-11-30), see `docs/spec-changelog.md`

Target: submission-ready by **Dec 4, 2026, 18:00 Riyadh time** (official deadline Dec 4, 2:00 PM PT = Dec 5, 01:00 Riyadh).

Rules for this plan:
- Property tests are written **with** each module, never postponed to the end.
- A detector is "done" only when its unit tests, property tests, benchmark run and (where applicable) replica test pass (Requirement 10.5).
- If behind schedule, cut from the bottom of the day, and never cut the accuracy of detectors 1–3 to make room for detector 4.
- Tasks marked **(optional)** can be cut.
- **Critical path:** scaffold → import pipeline (stage A guards) → worker/client → evaluator. These are sequential; everything else can be developed in parallel or against hand-built fixtures.
- **Parallelizable work:** core/a1, core/r1c1, formula parser, findings layer, imposter detector, UI components, and replicas can all be developed against hand-built fixtures while the import pipeline is in progress.
- **Broken Rule go/no-go checkpoint:** decide at the end of Day 3 whether Broken Rule will ship, so Day 4 is not wasted on a module that will be cut. If in doubt, cut it.

## Day 1 (Nov 30): safe foundation and the first ghost

- [ ] 1. Scaffold the project
  - Vite **5.x** (pin the exact patch version; record it in `docs/dependencies.md`; inspect the generated runtime for `?worker&inline` on that version before committing to the CSP); React + TypeScript strict; Vitest; fast-check; Playwright
  - SheetJS from the official CDN tarball, **pinned to an exact version**; ZIP validation candidate `@zip.js/zip.js@2.25.1` (BSD-3-Clause), subject to the strict integration and adversarial acceptance gates in `tech.md`; commit `package-lock.json`
  - `LICENSE` (MIT), `README.md` stub, `docs/dependencies.md` (version + license per **runtime** dependency; fast-check listed if Broken Rule ships; Vite 5.x patch version listed), `docs/sources.md`, `docs/spec-changelog.md`
  - `.kiro/` committed, not in `.gitignore`
  - Production-only CSP meta tag exactly as in `tech.md` (including `connect-src 'none'`, `worker-src blob:`; do NOT add `data:` or `'unsafe-inline'` to `worker-src`)
  - Kiro hooks: (a) detector/core save → tests; (b) bench/detector save → `npm run bench`; (c) src/index.html save → network-API grep + CSP check; (d) package.json/package-lock.json save → reminder to update `docs/dependencies.md`
  - _Requirements: 2.2, 15.1, 15.2_
- [ ] 2. Core addressing
  - [ ] 2.1 `core/a1.ts`: cells, ranges, absolute markers, sheet-qualified refs
  - [ ] 2.2 Property 1 (A1 round trip)
  - _Requirements: 1.1_
- [ ] 3. Formula parser
  - [ ] 3.1 Tokenizer + precedence-climbing parser; `Unsupported(name)` nodes; formulas over 8,192 characters or nested deeper than 64 become `Unsupported` for that cell only (not an import failure)
  - [ ] 3.2 Unit tests: operators, precedence, ranges, sheet refs, unknown functions, formula limits
  - _Requirements: 1.5_
- [ ] 4. Pattern normalization
  - [ ] 4.1 `core/r1c1.ts`: AST → relative R1C1 pattern
  - [ ] 4.2 Property 2 (pattern invariance under fill-copy)
  - _Requirements: 5.1_
- [ ] 5. Import pipeline with guards
  - [ ] 5.1 `io/fileType.ts`: magic bytes identify only ZIP/CFB containers; classify XLSX only after required OOXML package parts and relationships are validated; classify XLS only after a CFB directory `Workbook`/`Book` stream and valid BIFF BOF record are found; reject generic ZIP/CFB files.
  - [ ] 5.2 `io/guards.ts` stage A (before SheetJS): enforce compressed size; independently locate EOCD and walk the bounded central directory; reject ZIP64; enforce entry count, central-directory size, declared per-entry/aggregate sizes and worksheet-part count. Use `@zip.js/zip.js/lib/zip-core-native.js` from `@zip.js/zip.js@2.25.1` (not the root WASM/ZipFS entry point). Construct `ZipReader` with `useWebWorkers: false`; call `getEntries()` with `strictness: 'strict'`, `filenameValidation: 'strict'`, `checkAmbiguity: true` and a deterministic `normalizeFilename` callback (Unicode NFC, then the Unicode Default Case Folding mapping from a pinned Unicode version, then NFC again (NFC → Default Case Folding → NFC); use the default non-Turkic mapping; do not substitute locale-sensitive `toLocaleLowerCase()` or assume JavaScript `toLowerCase()` is full case folding). `checkAmbiguity: true` is required to reject duplicate names after normalization; the callback alone does not reject collisions. For each regular file entry call `getData()` with `useWebWorkers: false`, `strictness: 'strict'`, `checkCrc32: true` and `checkOverlappingEntry: true`; process every regular file entry sequentially and stream its output into a custom bounded `WritableStream` with actual per-entry/aggregate accounting (200 MB each), compare actual and declared sizes, and retain no inflated payloads. Never use in-memory `Uint8ArrayWriter`/`BlobWriter` or concurrent extraction. Independently parse and validate local headers and data descriptors for every central-directory entry, including directories; compute each complete occupied byte range from local-header start through data descriptor and reject out-of-bounds or overlapping ranges across all entries. Directory entries MUST have zero compressed/uncompressed sizes and no data-descriptor flag; reject otherwise. This independent pass is mandatory because the public TypeScript `DirectoryEntry` type does not expose `getData()`. For every regular file entry, additionally call `getData()` sequentially with `checkOverlappingEntry: true` as defense in depth. Reject traversal, local-header/data-descriptor disagreement (both descriptor forms: with and without signature), overlapping data, CRC mismatch, malformed/truncated streams and size mismatch. Stage-B limits run immediately after SheetJS: sheet count and non-empty cell count. Tests MUST include ZIP64, entry/central-directory/declared/actual size limits, malformed deflate, CRC mismatch, data-descriptor mismatch, local-header mismatch, overlapping entries (including overlaps involving directory entries), directory entries with non-zero data or data-descriptor flags, exact and normalized duplicate names (including multi-code-point folds, sigma variants and canonically equivalent combining sequences), traversal, cancellation on budget exceedance, no retained inflated payloads, and a production-build network-silence check proving no WASM/worker asset is fetched. **⚠️ Highest-risk task on Day 1.** If the complete gate is not implemented and adversarially tested, the import path remains **closed** — no file-size-only stub is acceptable. Other modules may be developed against hand-built fixtures. No XLSX file may reach SheetJS until all stage-A checks pass.
  - [ ] 5.3 Property 15 (stage-A guards stop the import before SheetJS; formula limits do not)
  - [ ] 5.4 `core/model.ts`: read-only `WorkbookModel` and `Sheet` classes with private `#cells`, frozen `CellModel`, `Overlay`
  - [ ] 5.5 `io/importWorkbook.ts`: SheetJS `read` with `cellFormula: true` → model with patterns, unsupported flags, lastRow/lastCol, SHA-256
  - [ ] 5.6 Property 10 (non-mutation through every public path, also in the production build configuration)
  - _Requirements: 1.1–1.6, 9.2_
- [ ] 6. Range Ghost detector
  - [ ] 6.0 Build reusable per-sheet data-block and aggregate indexes in one pass; avoid full-sheet rescan per aggregate candidate; add dense-formula benchmark.
  - [ ] 6.1 Data-block walk (numeric constants **and** numeric formulas; stop at overlapping aggregates), sibling check across the row/column per Requirement 4.3, suggested range, evidence
  - [ ] 6.2 Unit tests on hand-built models
  - [ ] 6.3 Properties 3, 4 and 5
  - _Requirements: 4.1–4.6_

## Day 2 (Dec 1): second ghost, worker, first UI, first replica

> ⚠️ Kiro credit requests close **Dec 1, 12:00 PM PT = 23:00 Riyadh**. Request them before then if not done yet.

- [ ] 7. Imposter Cell detector
  - [ ] 7.1 Run segmentation, majority pattern, inconsistent and hard-coded kinds, expected formula, de-duplication
  - [ ] 7.1b Formula-density check (≥ 2/3 formulas) before a sequence counts as a run; hard-coded rule uses nearest formula neighbours within 2 cells
  - [ ] 7.2 Unit tests, Property 6 and Property 6b (sparse formulas raise no imposters)
  - _Requirements: 5.1–5.7_
- [ ] 8. Findings layer
  - [ ] 8.1 Types, SHA-256 (16 hex) IDs, sorting
  - [ ] 8.2 Property 11 (determinism)
  - _Requirements: 8.1, 8.2, 8.5_
- [ ] 9. Worker and client
  - [ ] 9.1 `analyze.worker.ts`, imported with `?worker&inline`, self-contained (no dynamic import); answers `init` with `ready` echoing the `workerId`; `requestId` on every other message; progress between batches; distinguishes protocol `{ kind: 'error' }` (typed result) from browser `Worker error` event (crash)
  - [ ] 9.2 `worker/client.ts` (`WorkerClient`): **receives worker constructor as a parameter** (`new WorkerClient(WorkerCtor)` — do not hard-code the import); state machine `starting → ready → busy → ready`, `restarting`, `failed`; new `workerId` per instance; ignore foreign `ready`; cancel = terminate + call the constructor again (fresh Blob URL, never reused) + wait for `ready` with 10 s timeout; **post-ready crash** (`error`/`messageerror` after `ready`) = same terminate + restart path + 10 s timeout + one retry + `failed` on second failure, with visible error reason and user-controlled Retry (no automatic replay of interrupted analysis); protocol `{ kind: 'error' }` message = transition `busy → ready` only (no restart); `error`/`messageerror` listeners attached for the full lifetime of every worker instance; stale-result dropping by both `workerId` and `requestId`
  - [ ] 9.3 Properties 13 (no network, unit level) and 16 (worker lifecycle, using a fake worker constructor that can: answer with wrong `workerId`, time out before `ready`, crash before `ready`, crash after `ready` while busy, return stale `requestId`, fail on restart)
  - _Requirements: 2.1, 9.2, 13.1, 13.3–13.7_
- [ ] 10. First usable UI
  - [ ] 10.1 Drop zone, local-processing badge, virtualized grid, findings list, finding card with evidence, Cancel button
  - [ ] 10.2 Click a finding → scroll and outline its cells
  - _Requirements: 2.3, 3.1–3.4, 8.1–8.3, 13.3_
- [ ] 11. Reinhart–Rogoff-style replica
  - [ ] 11.1 `src/demo/replicas.ts` `buildRRReplica()`; "Load replica" button that generates it in memory; download button; `scripts/makeReplicas.ts` uses the same function
  - [ ] 11.2 Replica test: Range Ghost `HIGH`, suggested range rows 30–49
  - _Requirements: 11.1, 11.3–11.5_
- [ ] 12. Network-silence browser test
  - [ ] 12.1 Playwright against `vite preview`, one test per flow, each starting from "ready" and failing on any request: (a) user file import + analysis; (b) each replica; (c) source CSV comparison; (d) fix preview; (e) JSON/Markdown export and replica download; (f) rule search (if Broken Rule ships; add when task 19 lands); (g) start a long analysis, cancel, analyze again; (h) simulate worker start-up failure via `page.addInitScript(() => { const orig = URL.createObjectURL; let n = 0; URL.createObjectURL = function(...a) { if (n++ === 0) throw new Error('simulated'); return orig.apply(this, a); }; })` before `page.goto` — verify: the app shows the failure reason and a Retry button; clicking Retry produces a working worker; the blocked fallback creates no network request; zero network requests throughout.
  - [ ] 12.2 Assert the built `index.html` contains the CSP with `connect-src 'none'` and `worker-src blob:` (and does NOT contain `data:` or `'unsafe-inline'` in `worker-src`); assert zero CSP violations and no runtime inline style attributes/unapproved style blocks across flows.
  - Re-run 12.1 after tasks 15, 17, 19 and 21, since those add flows (c), (d), (f) and (e)
  - _Requirements: 2.1, 2.2, 2.5, 13.5, 13.6, 13.7_

## Day 3 (Dec 2): evaluator, truncation, previews

- [ ] 13. Evaluator
  - [ ] 13.1 AST interpreter with the semantics table in `tech.md` (blanks, text, booleans, errors, cached values), memoized evaluated-path recompute, lazy `IF`, cycle detection, path-sensitive `Unsupported` propagation
  - [ ] 13.2 Calibration against cached values; per-sheet agreement rate; "low confidence" label below 99%
  - [ ] 13.2b `IF` (lazy), `IFERROR` (Excel errors only), and `ROUND` using the **BigInt decimal coefficient algorithm** in `tech.md`: (1) normalise `x` to 15 sig digits using the ECMAScript `toPrecision` larger-coefficient tie rule; (2) extract M (15-digit BigInt integer) and E via the production decimal representation; (3) compute `shift = E + n`; (4) apply Cases A–D entirely in BigInt; (5) convert `k` to a Number by building the exact decimal string `numStr` from `k.toString()` and `n` (see Step 7 in tech.md) and calling `Number(numStr)` — **never** `Number(k) * Math.pow(10, -n)`, which underflows to 0 for large positive `n` such as 330; return `#NUM!` if `Number(numStr)` is not finite. All required test cases including all three counterexamples: `ROUND(1.2345678901234567E-300,309)=1.23456789E-300`; `ROUND(1.7E+308,-308)=#NUM!`; `ROUND(1E-320,330)=0`, `ROUND(1E-320,324)=0`, `ROUND(5E-324,324)=0`, `ROUND(-1E-320,330)=0` after Excel worksheet numeric canonicalization; `ROUND(2.22507385850721E-308,308)=0` because the non-zero decimal result `2E-308` converts to a binary64 subnormal and must flush to positive zero; and the 15-digit normalization tie cases `ROUND(1234567890123445,-1)=1234567890123450` and `ROUND(1000000000000005,-1)=1000000000000010`. Add `Object.is` assertions for `ROUND(-0,2) === -0`, `ROUND(+0,2) === +0`, `ROUND(-0.1,0) === -0`, and imported non-zero subnormals canonicalizing to `+0`.
  - [ ] 13.3 Properties 8 (vs reference implementation), 14 (Unsupported propagates only on evaluated paths; include lazy-IF untaken-branch regressions) and 17 (IF / IFERROR / ROUND — using the independent oracle in design.md Property 17; oracle decodes binary64 into an exact rational and uses independent BigInt quotient/remainder normalization (no `toPrecision`/`toExponential`); it shares only the final `Number(decimalString)` conversion with production; generation covers all four Cases A–D, all three counterexample inputs, the Excel worksheet numeric domain, explicit subnormal-to-zero cases, signed-zero preservation cases (imported `-0`, `ROUND(-0,n)`, negative normal inputs rounding to `-0`, and subnormal inputs/results flushing to `+0`), boundary values around the minimum positive normal and values near MAX_VALUE with negative n)
  - _Requirements: 14.1–14.6_
- [ ] 14. Range Ghost impact numbers (before/after) using the evaluator *(requires task 13 to be complete first)*
  - _Requirements: 4.2_
- [ ] 15. Truncation Wraith
  - [ ] 15.1 Limit signal (`HIGH`, "possible truncation")
  - [ ] 15.2 CSV parser with limits; multiset key comparison and the full table in design.md (`CONFIRMED` only with keys + same-scope confirmation; `HIGH` otherwise; `NOTE` for extras); inferred cause `tail-cut` (strict-prefix sequence match) / `limit-hit` / `unknown`, always labeled "inferred"; unit tests for the five must-hold sequence cases in design.md (reordered, middle removed, duplicates)
  - [ ] 15.3 `SourceCompare.tsx`: sheet, `hasHeader` toggle, key column on each side, same-scope confirmation checkbox (unchecked by default)
  - [ ] 15.4 Property 7 (including the `[A, A, B]` vs `[A, B]` case)
  - _Requirements: 6.1–6.11_
- [ ] 16. PHE-style replica
  - [ ] 16.1 `buildPHEReplica()`: legacy XLS with data ending exactly at row 65,536 and a `TestId` key; CSV with more records. **The XLS rows (rows 2–65,536, in row order) must appear as the first records of the CSV in the same key-column order; additional CSV records follow after them so that the XLS key sequence is a strict prefix of the CSV key sequence** (required for `tail-cut` inference). **Measure actual generation time on a representative laptop before choosing a threading strategy.** If synchronous main-thread generation freezes the UI for an unacceptable duration, run generation inside the worker with a progress/completion message; otherwise a main-thread 'Generating replica…' spinner is acceptable. Do not state an unverified time range. In-browser button and download.
  - [ ] 16.2 Replica test: `HIGH` without source; `HIGH` with source and keys but no scope confirmation; `CONFIRMED` with keys + scope confirmation, correct missing count, inferred cause `tail-cut` + `limit-hit`
  - _Requirements: 11.2–11.4_
- [ ] 17. Fix preview
  - [ ] 17.1 Overlay model, apply suggested fix, before/after values, re-run detector
  - [ ] 17.2 Property 12
  - _Requirements: 9.1–9.3_

## Day 4 (Dec 3): benchmark first, then rules, polish, deploy

- [ ] 18. Benchmark for every shipped detector (before Broken Rule: measured accuracy matters more)
  - [ ] 18.1 Seeded generator with ground truth for detectors 1–3
  - [ ] 18.2 `bench/run.ts` → `docs/benchmark-results.md` (per-detector TP/FP/FN, precision, recall, seed, version)
  - [ ] 18.3 Fix weaknesses the benchmark reveals; re-run
  - _Requirements: 10.1–10.3, 10.5_
- [ ] 19. Broken Rule detector **(optional, cut first if behind — decide go/no-go by end of Day 3)**
  - [ ] 19.1 Rule editor (bounds, equals, monotonic) and static checks
  - [ ] 19.2 fast-check search with seed, shrunk counterexample, unsupported-cone refusal, "no counterexample found in N runs" wording, cancellable through the worker client
  - [ ] 19.3 Property 9
  - [ ] 19.4 Add planted-logic-error cases to the benchmark generator and re-run `npm run bench`; update `docs/benchmark-results.md` to include Broken Rule results. **If 19.4 is not complete, Broken Rule does not ship, or ships labeled "experimental, not measured" everywhere it appears. The updated benchmark file is required before Broken Rule is considered shipped.**
  - _Requirements: 7.1–7.6, 10.4_
- [ ] 20. Haunted UI polish
  - Theme, glow with reduced-motion fallback, icons and text labels, keyboard navigation, contrast check, diagnostics panel
  - _Requirements: 12.1–12.5, 14.4_
- [ ] 21. Exports: findings as JSON and Markdown (generated locally, Blob download)
  - _Requirements: 8.4_
- [ ] 22. Patched-copy download **(optional)**
  - _Requirements: 9.4_
- [ ] 23. Clean `npm ci && npm run build && npm test && npm run test:e2e`
  - _Requirements: 15.3_
- [ ] 24. Static deployment (**owner's explicit approval required before publishing**)
  - _Requirements: 13.2_

## Day 5 (Dec 4): submission

- [ ] 25. README: one-line differentiator first; problem; how to run; supported subset and limits; benchmark table labeled "synthetic planted-bug benchmark" (shipped detectors only); replica framing with references from `docs/sources.md`; privacy statement and CSP; license
- [ ] 26. `docs/kiro-usage.md` → Devpost "How we used Kiro" (specs, Correctness/PBT, steering, hooks, concrete before/after examples, the r1 → r2 → r2.1 → r2.2 spec revisions)
- [ ] 27. Demo video under 3 minutes (public YouTube, no copyrighted music): hook (≤ 20 s); Reinhart–Rogoff replica catch; PHE replica: suspicion → confirmed with keys and scope confirmation; benchmark numbers; network panel showing zero requests; Kiro workflow glimpse
- [ ] 28. Final checks: public GitHub repo with visible MIT license, `.kiro/` at root, working app URL, all tests green, benchmark file current (**owner's approval before making the repo public**)
- [ ] 29. Submit on Devpost **before 18:00 Riyadh** (**owner's approval before submitting**)
