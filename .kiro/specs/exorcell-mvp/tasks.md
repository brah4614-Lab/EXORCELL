# Implementation Plan: EXORCELL MVP

**Approved baseline:** r2.7 (owner approval recorded 2026-12-01); see `docs/spec-changelog.md` and `docs/STATUS-2026-12-01.md`.

**Historical internal target:** Dec 4, 2026, 18:00 Riyadh. **Official close:** Dec 5, 2026, 01:00 Riyadh (Dec 4, 2:00 PM Pacific). The owner reports submitting the Devpost entry at 00:58 Riyadh on Dec 5; this is owner-reported, not an independently retrieved Devpost audit record.

**Four-day execution window (Riyadh):** Dec 1–4, 2026. Day 1 foundations and ZIP guard implementation; Day 2 closes the hard XLSX security gate by 23:59; Day 3 evaluator, truncation, replicas and benchmark; Day 4 clean build/tests, documentation and preparation for owner-gated release. The internal target was a planning milestone, not the official close. The owner reports submission at 00:58 Riyadh on Dec 5, before the 01:00 official close.

Rules for this plan:
- Property tests are written **with** each module, never postponed to the end; `fast-check` is dev-only and never enters the production bundle.
- A detector is "done" only when its unit tests, property tests, benchmark run and (where applicable) replica test pass (Requirement 10.5).
- The approved product scope contains exactly three detectors: Range Ghost, Imposter Cell and Truncation Wraith. Broken Rule and patched-copy download were removed by the owner on 2026-12-01.
- **Critical path:** task 1 scaffold → task 5 file-type and XLSX Stage-A preflight → task 5.3/5.5 guarded import and immutable model → task 9 worker/client → task 13 evaluator → task 18 benchmark → task 21 clean build/test/E2E. No XLSX reaches SheetJS before the full Stage-A gate passes.
- **Parallelizable work:** core addressing, formula parsing, pattern normalization, detector fixtures, findings and UI can be developed against hand-built fixtures while the guarded import pipeline is in progress.
- If behind schedule, cut from the bottom of the day, but never weaken the XLSX security gate, detector 1–3 accuracy, or required tests.
- Task identifiers are contiguous after removing the former task 19 and task 22; former task numbers 20–29 are remapped to 19–27.

## Day 1 — Tuesday, Dec 1: scaffold, core foundations and XLSX gate implementation

- [x] 1. Scaffold the project
  - Vite **8.4.0** (pin the exact patch version; record it in `docs/dependencies.md`; inspect the generated runtime for `?worker&inline` on that version before committing to the CSP); React + TypeScript strict; Vitest **5.1.2**; `fast-check` as a **dev-only** property-testing dependency; Playwright
  - SheetJS from the official CDN tarball, **pinned to an exact version**; ZIP validation candidate `@zip.js/zip.js@2.25.1` (BSD-3-Clause), subject to the strict integration and adversarial acceptance gates in `tech.md`; commit `package-lock.json`
  - `LICENSE` (MIT), `README.md` stub, `docs/dependencies.md` (version + license per **runtime** dependency; record dev-only test tools separately; Vite **8.4.0** version listed), `docs/sources.md`, `docs/spec-changelog.md`; `docs/kiro-usage.md` is pre-created as the mandatory session log
  - `.kiro/` committed, not in `.gitignore`
  - Production-only CSP meta tag exactly as in `tech.md` (including `connect-src 'none'`, `worker-src blob:`; do NOT add `data:` or `'unsafe-inline'` to `worker-src`)
  - Kiro hooks: (a) detector/core save → tests; (b) bench/detector save → `npm run bench`; (c) src/index.html save → network-API grep + CSP check; (d) package.json/package-lock.json save → reminder to update `docs/dependencies.md`
  - _Requirements: 2.2, 15.1, 15.2_
- [x] 2. Core addressing
  - [x] 2.1 `core/a1.ts`: cells, ranges, absolute markers, sheet-qualified refs
  - [x] 2.2 Property 1 (A1 round trip)
  - _Requirements: 1.1_
- [x] 3. Formula parser
  - [x] 3.1 Tokenizer + precedence-climbing parser; `Unsupported(name)` nodes; formulas over 8,192 characters or nested deeper than 64 become `Unsupported` for that cell only (not an import failure)
  - [x] 3.2 Unit tests: operators, precedence, ranges, sheet refs, unknown functions, formula limits
  - _Requirements: 1.5_
- [x] 4. Pattern normalization
  - [x] 4.1 `core/r1c1.ts`: AST → relative R1C1 pattern
  - [x] 4.2 Property 2 (pattern invariance under fill-copy)
  - _Requirements: 5.1_
- [ ] 5. Import pipeline with guards — implementation sub-tasks 5.1, 5.2, 5.5 and 5.6 are implemented and tested; the overall security-acceptance gate remains OPEN until independent review and full XLSX/XLS acceptance evidence are complete.
  - [x] 5.1 `io/fileType.ts`: magic bytes identify only ZIP/CFB containers; classify XLSX only after required OOXML package parts and relationships are validated; classify XLS only after a CFB directory `Workbook`/`Book` stream and valid BIFF BOF record are found; reject generic ZIP/CFB files.
    - Historical K5 status at the 2026-12-04 checkpoint: XLSX classification now requires semantic OOXML validation (`src/io/ooxml.ts`) and XLS requires full CFB structure plus a BOF/globals walk; code and tests exist, but the XLSX and XLS acceptance decisions are NOT ACCEPTED (see `docs/k5-security-evidence.md`).
  - [x] 5.2 `io/guards.ts` stage A (before SheetJS): enforce compressed size; independently locate EOCD and walk the bounded central directory; reject ZIP64; enforce entry count, central-directory size, declared per-entry/aggregate sizes and worksheet-part count. Use `@zip.js/zip.js/lib/zip-core-native.js` from `@zip.js/zip.js@2.25.1` (not the root WASM/ZipFS entry point). Construct `ZipReader` with `useWebWorkers: false`; call `getEntries()` with `strictness: 'strict'`, `filenameValidation: 'strict'`, `checkAmbiguity: true` and a deterministic `normalizeFilename` callback (Unicode NFC, then the Unicode Default Case Folding mapping from a pinned Unicode version, then NFC again (NFC → Default Case Folding → NFC); use the default non-Turkic mapping; do not substitute locale-sensitive `toLocaleLowerCase()` or assume JavaScript `toLowerCase()` is full case folding). `checkAmbiguity: true` is required to reject duplicate names after normalization; the callback alone does not reject collisions. For each regular file entry call `getData()` with `useWebWorkers: false`, `strictness: 'strict'`, `checkCrc32: true` and `checkOverlappingEntry: true`; process every regular file entry sequentially and stream its output into a custom bounded `WritableStream` with actual per-entry/aggregate accounting (200 MB each), compare actual and declared sizes, and retain no inflated payloads. Never use in-memory `Uint8ArrayWriter`/`BlobWriter` or concurrent extraction. Independently parse and validate local headers and data descriptors for every central-directory entry, including directories; compute each complete occupied byte range from local-header start through data descriptor and reject out-of-bounds or overlapping ranges across all entries. Directory entries MUST have zero compressed/uncompressed sizes and no data-descriptor flag; reject otherwise. This independent pass is mandatory because the public TypeScript `DirectoryEntry` type does not expose `getData()`. For every regular file entry, additionally call `getData()` sequentially with `checkOverlappingEntry: true` as defense in depth. Reject traversal, local-header/data-descriptor disagreement (both descriptor forms: with and without signature), overlapping data, CRC mismatch, malformed/truncated streams and size mismatch. Stage-B limits run immediately after SheetJS: sheet count and non-empty cell count. Tests MUST include ZIP64, entry/central-directory/declared/actual size limits, malformed deflate, CRC mismatch, data-descriptor mismatch, local-header mismatch, overlapping entries (including overlaps involving directory entries), directory entries with non-zero data or data-descriptor flags, exact and normalized duplicate names (including multi-code-point folds, sigma variants and canonically equivalent combining sequences), traversal, cancellation on budget exceedance, no retained inflated payloads, and a production-build network-silence check proving no WASM/worker asset is fetched. **⚠️ Highest-risk task.** Start on Dec 1 and complete by the end-of-day Dec 2 XLSX Security Gate checkpoint below. If the complete gate is not implemented and adversarially tested, the XLSX import path remains **closed** — no file-size-only stub is acceptable. Other modules may be developed against hand-built fixtures. No XLSX file may reach SheetJS until all stage-A checks pass.
    - Historical K5 status at the 2026-12-04 checkpoint: mid-stream cancellation, retained-manifest bounds, Stage-A memory measurements and the initial-load WASM/worker network audit are now evidenced; unresolved: SheetJS parse-phase memory, single-browser evidence, independent review. Parent task 5 stays open.
    - Historical K5 remediation record (2026-12-04): CFB sibling-tree/free-sector checks, BIFF BoundSheet sheet-reference checks, OOXML `sheetId` range/uniqueness and the `DecompressionStream`-less rejection are implemented and tested (`docs/k5-security-evidence.md` section 9).
    - 2026-12-05 current implementation: streaming worksheet XML preflight now enforces the XML/cell/coordinate/dense-slot ceilings before SheetJS; source bytes are protected with a defensive SheetJS copy. Cross-engine Chromium/Firefox/WebKit smoke and a Linux CI memory probe at the preflight ceiling passed in run 47457357679: 16/16 browser tests; 99,960 cells / 983,100 dense slots; +70 MiB RSS over baseline. XLSX/XLS remain NOT ACCEPTED pending independent review, full BIFF worksheet/XLS parse evidence and broader OS/device evidence.
    - 2026-12-05 follow-up branch fix/security-ooxml-parser-parity-20261205: H2 comment/CDATA/PI parser-differential regression tests exercise the real SheetJS adapter; all XML-like parts are streaming-validated and OOXML part selection is canonical/unambiguous. Worksheet structural tags (worksheet, dimension, sheetData, row, c) and workbook sheet-selection tags (sheets, sheet) are constrained to their validated SpreadsheetML hierarchy and namespace; misplaced/foreign tokens are rejected before SheetJS while valid prefixes remain supported. Relationship and content-type records must be empty elements, preventing nested records from creating parser-differential selection. CFB v3/v4 stream-size handling follows MS-CFB 2.6.3. XLS preflight inspects selected BIFF worksheet records and bounds cell count, row/column extent, dense footprint, shared-string count and record count. Current XLS ceilings are 262,144 cells, 335,536 row/dense metadata slots and 350,000 BIFF records; the cell cap preserves the built-in PHE replica. Exact-head CI runs 47485857686 (Push) and 47485862106 (PR) on b3c1dcdf3e554b6d7924c25f0b78c4d223ff2bde passed 25/25 files, 565/565 tests, 16/16 Playwright tests and npm audit (0 vulnerabilities). Linux Node 24 parse-memory deltas were XLSX +72 MiB, XLS +295 MiB at 262,144 cells, XLS dense +196 MiB at 99,841 cells / 335,360 slots, XLS row metadata +245 MiB at 335,536 slots, and 350,000 BIFF records +138 MiB. A 1,000,000-record flood previously reached +397 MiB and failed the 384 MiB threshold; the record cap was reduced and re-measured. These are single-run Linux measurements, not universal memory guarantees. This remains a branch-only remediation, not independent security acceptance: the BIFF record scan is not a complete semantic parser and other OS/device memory behavior remains unverified. Independent security review is outstanding. The user-file import gate remains disabled. 2026-12-06 remediation of the independent audit of e172ffb on the same branch: every non-opaque package part is XML-scanned and a content-type/relationship boundary keeps SheetJS from reading unscanned parts (N1); XLS SummaryInformation/DocumentSummaryInformation property sets are validated before SheetJS (N2); worksheet hyperlink and merged ranges and the BIFF MERGEDCELLS, PALETTE, CLRTCLIENT, HLINK/HLinkTooltip, ARRAY x FORMULA and legacy cell-id records are bounded; limits and labels are single-sourced; the CSV parser slices fields (same output, far lower memory). Exact-head CI runs 47579516057 (Push) and 47579520539 (PR) on 654abd3 passed 30/30 files, 628/628 tests, 16/16 Playwright tests and npm audit (0 vulnerabilities). Still NOT ACCEPTED pending independent re-review and browser/OS memory evidence; the user-file import gate remains disabled. 2026-12-06 focused closeout on the same branch (docs/k5-security-evidence.md section 13): BIFF CONTINUE records merged by SheetJS slurp() are bounded (no CONTINUE after length-checked records; 1 MiB / 8 MiB runs); formula text is budgeted (4,000,000 characters; XLS 8,000,000 token bytes); the XLSX array-formula scan is capped at 25,000,000 per worksheet; cells SheetJS creates for comments, threaded comments, VML notes and hyperlinks count toward the row/column caps and the dense-slot budget; OBJ/TxO, a scoped nested-parser inventory and the CSV compare path are documented with measurements; a Chromium renderer memory measurement runs in CI. Reviewed by the implementing agent only; still NOT ACCEPTED pending independent re-review; Firefox/WebKit, other OS and device memory remain unverified; the user-file import gate remains disabled.
  - [x] 5.3 Property 15 (stage-A guards stop the import before SheetJS; formula limits do not)
  - [x] 5.4 `core/model.ts`: read-only `WorkbookModel` and `Sheet` classes with private `#cells`, frozen `CellModel`, `Overlay`
  - [x] 5.5 `io/importWorkbook.ts`: SheetJS `read` with `cellFormula: true` → model with patterns, unsupported flags, lastRow/lastCol, SHA-256
  - [x] 5.6 Property 10 (non-mutation through every public path, also in the production build configuration)
  - _Requirements: 1.1–1.6, 9.2_
- [x] 6. Range Ghost detector
  - [x] 6.0 Per-sheet aggregate index (`indexAggregates`), sibling index keyed by axis/host/range start, and cached per-host data-block traversal (`blockCache`) avoid a full-sheet rescan for each candidate; dense 300,020-cell benchmark refreshed in CI 2026-12-05 (model 335 ms, detectors 246 ms on Node v24.22.3; not browser timing).
  - [x] 6.1 Data-block walk (numeric constants **and** numeric formulas; stop at overlapping aggregates), sibling check across the row/column per Requirement 4.3, suggested range, evidence
  - [x] 6.2 Unit tests on hand-built models
  - [x] 6.3 Properties 3, 4 and 5
  - _Requirements: 4.1–4.6_

## Day 2 — Wednesday, Dec 2: worker, first UI, replicas and XLSX security-gate decision

> ⚠️ Kiro credit request cutoff: **Tuesday, Dec 1, 2026 at 23:00 Riyadh time**. Submit the request before this cutoff if credits are still needed.

- [x] 7. Imposter Cell detector
  - [x] 7.1 Run segmentation, majority pattern, inconsistent and hard-coded kinds, expected formula, de-duplication
  - [x] 7.1b Formula-density check (≥ 2/3 formulas) before a sequence counts as a run; hard-coded rule uses nearest formula neighbours within 2 cells
  - [x] 7.2 Unit tests, Property 6 and Property 6b (sparse formulas raise no imposters)
  - _Requirements: 5.1–5.7_
- [x] 8. Findings layer
  - [x] 8.1 Types, SHA-256 (16 hex) IDs, sorting (independent hash/format/determinism regression test added in PR #13)
  - [x] 8.2 Property 11 (determinism)
  - _Requirements: 8.1, 8.2, 8.5_
- [x] 9. Worker and client
  - [x] 9.1 `analyze.worker.ts`, imported with `?worker&inline`, self-contained (no dynamic import); answers `init` with `ready` echoing the `workerId`; `requestId` on every other message; progress between batches; distinguishes protocol `{ kind: 'error' }` (typed result) from browser `Worker error` event (crash)
  - [x] 9.2 `worker/client.ts` (`WorkerClient`): **receives worker constructor as a parameter** (`new WorkerClient(WorkerCtor)` — do not hard-code the import); state machine `starting → ready → busy → ready`, `restarting`, `failed`; new `workerId` per instance; ignore foreign `ready`; cancel = terminate + call the constructor again (fresh Blob URL, never reused) + wait for `ready` with 10 s timeout; **post-ready crash** (`error`/`messageerror` after `ready`) = same terminate + restart path + 10 s timeout + one retry + `failed` on second failure, with visible error reason and user-controlled Retry (no automatic replay of interrupted analysis); protocol `{ kind: 'error' }` message = transition `busy → ready` only (no restart); `error`/`messageerror` listeners attached for the full lifetime of every worker instance; stale-result dropping by both `workerId` and `requestId`
  - [x] 9.3 Properties 13 (no network, unit level) and 16 (worker lifecycle, using a fake worker constructor that can: answer with wrong `workerId`, time out before `ready`, crash before `ready`, crash after `ready` while busy, return stale `requestId`, fail on restart)
  - _Requirements: 2.1, 9.2, 13.1, 13.3–13.7_
- [x] 10. First usable UI — supported replica/demo path is usable; untrusted workbook upload remains visibly paused under the security gate.
  - [x] 10.1 First screen displays the import-pause reason and replica actions; analysis screen provides the local-processing badge, virtualized grid, findings list, finding card with evidence, and Cancel. No direct file picker is exposed while the import gate is closed.
  - [x] 10.2 Selecting a comparison finding scrolls the virtualized grid and outlines affected cells (Playwright regression added to the PHE replica flow).
  - _Requirements: 2.3, 3.1–3.4, 8.1–8.3, 13.3_
- [x] 11. Reinhart–Rogoff-style replica
  - [x] 11.1 `src/demo/replicas.ts` `buildRRReplica()`; in-browser generate and download; `scripts/makeReplicas.ts` writes the RR XLSX, PHE XLS and PHE CSV using the same functions, validates signatures, and reports sizes/SHA-256. CI runs the helper into the ephemeral runner temp directory.
  - [x] 11.2 Replica test: Range Ghost `HIGH`, suggested range rows 30–49
  - _Requirements: 11.1, 11.3–11.5_
- [x] 12. Network-silence browser test
  - [x] 12.1 Playwright against `vite preview`; every supported analysis flow records requests from worker-ready through completion and asserts zero post-ready network requests. The user-file path is intentionally not an import test: it asserts a visible paused state, no file input and continued replica availability. Replica analysis, source CSV comparison, fix preview, JSON/Markdown export and replica download, cancel/re-analyze, worker failure/retry, initial-navigation asset audit (no WASM/external worker), and recorder-control coverage are all tested.
  - [x] 12.2 Assert the built `index.html` contains the CSP with `connect-src 'none'` and `worker-src blob:` (and does NOT contain `data:` or `'unsafe-inline'` in `worker-src`); assert zero CSP violations and no runtime inline style attributes/unapproved style blocks across flows.
  - Re-run 12.1 after tasks 15, 17 and 20, since those add source comparison, fix preview and export flows
  - _Requirements: 2.1, 2.2, 2.5, 13.5, 13.6, 13.7_

### XLSX Security Gate — hard checkpoint, Wednesday Dec 2, 23:59 Riyadh

**PASS only when all conditions are evidenced:** (1) EOCD/central-directory and ZIP64 checks pass; (2) every entry, including directory entries, has validated local-header/data-descriptor ranges with no overlap or out-of-bounds range; (3) bounded sequential streaming enforces actual per-entry and aggregate byte budgets, declared/actual size equality and CRC-32; (4) strict zip.js integration and Unicode NFC → pinned Default Case Folding → NFC duplicate checks pass; (5) adversarial fixtures cover all cases listed in task 5.2; (6) tests prove SheetJS is never called on any failing or incomplete Stage-A input; and (7) evidence shows no extracted payload accumulation or unexpected network/WASM/worker fetch.

**If PASS:** enable XLSX import only for this guarded code path and continue with the production-browser checks. Record the tested commit and evidence in `docs/kiro-usage.md` and `docs/STATUS-2026-12-01.md`.

**If NOT PASS by the checkpoint:** keep `.xlsx` import completely disabled and ensure no XLSX bytes can reach SheetJS. Present the owner with the validated-scope fallback: demo/replica flows only where independently tested; `.xls` input only if its CFB/BIFF validation independently passes; otherwise no user-file import claim. Label the limitation visibly. Do not weaken ZIP limits, skip adversarial tests, bypass guards, or describe XLSX as supported/usable. The full XLSX gate remains a release blocker for any claim of XLSX support.

## Day 3 — Thursday, Dec 3: evaluator, truncation, previews and measured accuracy

- [x] 13. Evaluator
  - [x] 13.1 AST interpreter with the semantics table in `tech.md` (blanks, text, booleans, errors, cached values), memoized evaluated-path recompute, lazy `IF`, cycle detection, path-sensitive `Unsupported` propagation
  - [x] 13.2 Calibration against cached values; per-sheet agreement rate; "low confidence" label below 99% (99% / 98% threshold boundary regression added in PR #13)
  - [x] 13.2b `IF` (lazy), `IFERROR` (Excel errors only), and `ROUND` using the **BigInt decimal coefficient algorithm** in `tech.md`: (1) normalise `x` to 15 sig digits using the ECMAScript `toPrecision` larger-coefficient tie rule; (2) extract M (15-digit BigInt integer) and E via the production decimal representation; (3) compute `shift = E + n`; (4) apply Cases A–D entirely in BigInt; (5) convert `k` to a Number by building the exact decimal string `numStr` from `k.toString()` and `n` (see Step 7 in tech.md) and calling `Number(numStr)` — **never** `Number(k) * Math.pow(10, -n)`, which underflows to 0 for large positive `n` such as 330; return `#NUM!` if `Number(numStr)` is not finite. All required test cases including all three counterexamples: `ROUND(1.2345678901234567E-300,309)=1.23456789E-300`; `ROUND(1.7E+308,-308)=#NUM!`; `ROUND(1E-320,330)=0`, `ROUND(1E-320,324)=0`, `ROUND(5E-324,324)=0`, `ROUND(-1E-320,330)=0` after Excel worksheet numeric canonicalization; `ROUND(2.22507385850721E-308,308)=0` because the non-zero decimal result `2E-308` converts to a binary64 subnormal and must flush to positive zero; and the 15-digit normalization tie cases `ROUND(1234567890123445,-1)=1234567890123450` and `ROUND(1000000000000005,-1)=1000000000000010`. Add `Object.is` assertions for `ROUND(-0,2) === -0`, `ROUND(+0,2) === +0`, `ROUND(-0.1,0) === -0`, and imported non-zero subnormals canonicalizing to `+0`.
  - [x] 13.3 Properties 8 (vs reference implementation), 14 (Unsupported propagates only on evaluated paths; include lazy-IF untaken-branch regressions) and 17 (IF / IFERROR / ROUND — using the independent oracle in design.md Property 17; oracle decodes binary64 into an exact rational and uses independent BigInt quotient/remainder normalization (no `toPrecision`/`toExponential`); it shares only the final `Number(decimalString)` conversion with production; generation covers all four Cases A–D, all three counterexample inputs, the Excel worksheet numeric domain, explicit subnormal-to-zero cases, signed-zero preservation cases (imported `-0`, `ROUND(-0,n)`, negative normal inputs rounding to `-0`, and subnormal inputs/results flushing to `+0`), boundary values around the minimum positive normal and values near MAX_VALUE with negative n)
  - _Requirements: 14.1–14.6_
- [x] 14. Range Ghost impact numbers (before/after) using the evaluator *(requires task 13 to be complete first)*
  - _Requirements: 4.2_
- [x] 15. Truncation Wraith
  - [x] 15.1 Limit signal (`HIGH`, "possible truncation")
  - [x] 15.2 CSV parser with limits; multiset key comparison and the full table in design.md (`CONFIRMED` only with keys + same-scope confirmation; `HIGH` otherwise; `NOTE` for extras); inferred cause `tail-cut` (strict-prefix sequence match) / `limit-hit` / `unknown`, always labeled "inferred"; unit tests for the five must-hold sequence cases in design.md (reordered, middle removed, duplicates)
  - [x] 15.3 `SourceCompare.tsx`: sheet, `hasHeader` toggle, key column on each side, same-scope confirmation checkbox (unchecked by default)
  - [x] 15.4 Property 7 (including the `[A, A, B]` vs `[A, B]` case)
  - _Requirements: 6.1–6.11_
- [x] 16. PHE-style replica
  - [x] 16.1 `buildPHEReplica()`: legacy XLS with data ending exactly at row 65,536 and a `TestId` key; CSV with more records. **The XLS rows (rows 2–65,536, in row order) must appear as the first records of the CSV in the same key-column order; additional CSV records follow after them so that the XLS key sequence is a strict prefix of the CSV key sequence** (required for `tail-cut` inference). **Measure actual generation time on a representative laptop before choosing a threading strategy.** If synchronous main-thread generation freezes the UI for an unacceptable duration, run generation inside the worker with a progress/completion message; otherwise a main-thread 'Generating replica…' spinner is acceptable. Do not state an unverified time range. In-browser button and download.
  - [x] 16.2 Replica test: `HIGH` without source; `HIGH` with source and keys but no scope confirmation; `CONFIRMED` with keys + scope confirmation, correct missing count, inferred cause `tail-cut` + `limit-hit`
  - _Requirements: 11.2–11.4_
- [x] 17. Fix preview (bounded 200-cell preview now exposes total count and truncation state)
  - [x] 17.1 Overlay model, apply suggested fix, before/after values, re-run detector
  - [x] 17.2 Property 12
  - _Requirements: 9.1–9.3_

### Day 3 milestone — benchmark, Thursday Dec 3

- [x] 18. Benchmark for the three shipped detectors
  - [x] 18.1 Seeded generator with ground truth for detectors 1–3
  - [x] 18.2 `bench/run.ts` → `docs/benchmark-results.md` (per-detector TP/FP/FN, precision, recall, seed, version)
  - [x] 18.3 Re-run after remediation; CI seed-20261203 benchmark on 2026-12-05 produced 0 misses and did not reveal new eligible false positives (PR #14 CI run 47449686722).
  - _Requirements: 10.1–10.3, 10.5_
## Day 4 — Friday, Dec 4: final validation, documentation and owner-gated release decisions

> **Historical owner-only release gates (written before the owner actions):** The owner subsequently authorized and completed the public repository, GitHub Pages deployment, and personal Devpost submission. Their verified/owner-reported status is recorded in the 2026-12-05 reconciliation below. This plan does not authorize changes to the already-submitted Devpost entry or its video.

- [x] 19. Haunted UI polish
  - Theme, glow with reduced-motion fallback, icons and text labels, keyboard navigation, contrast check, diagnostics panel
  - _Requirements: 12.1–12.5, 14.4_
- [x] 20. Exports: findings as JSON and Markdown (generated locally, Blob download)
  - _Requirements: 8.4_
- [x] 21. Clean `npm ci && npm run build && npm test && npm run test:e2e` (latest exact-main CI [47460286747](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460286747) on `71a22377`: 25 files / 538 tests; 16 Playwright tests; npm audit 0 vulnerabilities; pre-SheetJS worksheet memory probe passed).
  - _Requirements: 15.3_
- [x] 22. Static deployment (owner-authorized; latest Pages deployment [47460286843](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460286843) and post-deployment live-site check [47460371223](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460371223) both passed on main `71a22377`).
  - _Requirements: 13.2_

- [x] 23. README: one-line differentiator first; problem; how to run; supported subset and limits; benchmark table labeled "synthetic planted-bug benchmark" (three shipped detectors only); replica framing with references from `docs/sources.md`; privacy statement and CSP; license; explicitly state XLSX availability only if the Dec 2 gate passed (updated K5 evidence and current CSV limits; direct XLSX/XLS import disclosed as disabled)
- [x] 24. Maintain `docs/kiro-usage.md` for **every Kiro work session**; prepare Devpost "How we used Kiro" from actual evidence (specs, Correctness/PBT, steering, hooks, concrete before/after examples, review corrections and task-level implementation sessions). Never invent prompts, tool actions, tests or results. (K1–K4 have execution records; K4's historical diagnostic `it.fails` cases remain branch-only; K3 hook outcomes are qualified as indirect/unconfirmed.)
- [x] 25. Demo video under 3 minutes — CLOSED on 2026-12-05 by the owner's explicit confirmation that the submitted video is correct, playable, under the required duration and compliant with the full requested content checklist, including the disabled file-format disclosure and no prohibited copyrighted material. The submitted video was not edited, replaced or re-uploaded.
- [x] 26. Final checks: source repository content, visible MIT license, `.kiro/` at root, production build, tests, benchmark and Pages publication. Verified on latest `main` SHA `71a223777b2bf1b71aeba1c5fb1a53fc686fb2e6`: CI run [47460286747](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460286747) passed 25/25 files and 538/538 tests, benchmark, generated replica validation, production build, CSP, worksheet-boundary memory probe, 16/16 Playwright tests, dependency audit (0 vulnerabilities), and uploaded evidence. Pages deployment [47460286843](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460286843) and post-deployment live-site smoke test [47460371223](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460371223) both passed.
- [x] 27. Devpost submission — owner reports submitting on 2026-12-05 at 00:58 Riyadh, two minutes before the official 01:00 close. This is an owner-reported status, not a claim that this repository independently read the Devpost submission record.


## Post-submission reconciliation — 2026-12-05

- Devpost status: owner reports submitted at 00:58 Riyadh; original submission content/video was not altered by post-submission project updates.
- PRs #13, #14 and #15 remain merged; PR [#17](https://github.com/brah4614-Lab/EXORCELL/pull/17) added the streaming pre-SheetJS worksheet resource gate (application commit `a2d8b9b1`); and PR [#18](https://github.com/brah4614-Lab/EXORCELL/pull/18) reconciled the final audit documentation. PR [#20](https://github.com/brah4614-Lab/EXORCELL/pull/20) then modernized all GitHub Actions to signed, full-SHA-pinned Node 24 releases. Latest repository head is `71a223777b2bf1b71aeba1c5fb1a53fc686fb2e6`.
- Latest exact-head `main` CI [47460286747](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460286747), Pages deployment [47460286843](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460286843), and post-deployment live-site smoke test [47460371223](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460371223) all passed on exact repository head `71a223777b2bf1b71aeba1c5fb1a53fc686fb2e6`.
- Verified completions are checked above. Task 25 is closed by the owner's confirmation. K4 is complete as a separately documented Kiro CLI review session with a passing full CI run on its final branch head. Only the overall task 5 security-acceptance gate remains open; its implementation sub-tasks 5.1, 5.2, 5.5 and 5.6 are complete, but untrusted XLSX/XLS import remains disabled pending independent security review and unresolved BIFF/XLS/platform evidence.
- Do not enable user-file XLSX or XLS import until independent security review, complete BIFF worksheet/XLS parse-resource acceptance and broader OS/device evidence are satisfied. Chromium/Firefox/WebKit browser-engine checks now pass on Linux; they do not establish cross-OS/mobile certification.
