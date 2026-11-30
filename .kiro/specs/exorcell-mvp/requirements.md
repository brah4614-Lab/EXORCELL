# Requirements Document: EXORCELL MVP

**Revision:** r2.7 (2026-11-30), see `docs/spec-changelog.md`

## Introduction

EXORCELL is a browser-based spreadsheet integrity auditor. A user drops an Excel workbook into the page; EXORCELL analyzes it locally and reports "possessed" cells: silent errors such as aggregate ranges that stop short of their data, formulas that break their neighbors' pattern, data cut off at file-format limits, and violations of user-defined rules. Every finding carries a confidence level and reproducible evidence. Nothing leaves the browser.

This MVP targets the Kiroween 2026 hackathon (Frankenstein category). Scope is deliberately small: four detectors in priority order, a haunted-but-readable UI, a reproducible benchmark, and two illustrative replicas of real spreadsheet incidents.

## Glossary

- **Workbook model**: the in-memory, immutable representation of a parsed workbook (sheets, cells, values, formulas).
- **Aggregate formula**: a formula whose top-level call is SUM, AVERAGE, MIN, MAX, COUNT or COUNTA.
- **Data block**: a maximal contiguous run, along one row or one column, of cells with numeric values (constants or formulas), ended by a non-numeric cell or by an aggregate formula whose range overlaps the run (a total row).
- **Sibling aggregate**: see Requirement 4.3.
- **Ready**: the state in which every script, including the analysis worker, has loaded; after it, no network request is allowed.
- **Formula run**: a contiguous run of at least 3 non-empty cells in one row or column in which formulas make up at least two-thirds of the cells (see Requirement 5.1).
- **Key multiset**: the list of key values with their occurrence counts (a key that appears twice counts twice).
- **Same-scope confirmation**: the user's explicit statement, given in the comparison dialog, that the source file and the sheet are meant to contain the same records (same period, filter and population).
- **Pattern**: a formula normalized to relative R1C1 notation, so that copied formulas share the same pattern.
- **Finding**: one reported issue with detector, confidence, location, explanation and evidence.
- **Confidence**: `CONFIRMED` (proven by comparison or counterexample), `HIGH`, `MEDIUM`, `NOTE`.
- **Supported subset**: the formula features listed in `.kiro/steering/tech.md`.

## Requirements

### Requirement 1: Local workbook import

**User Story:** As a spreadsheet user, I want to open my workbook in the browser without uploading it, so that I can audit sensitive files safely.

#### Acceptance Criteria

1. WHEN the user drops or selects a file with extension `.xlsx` or `.xls` THEN EXORCELL SHALL parse it locally and build a workbook model containing every sheet's cell values and formulas.
2. WHEN a file is imported THEN EXORCELL SHALL use magic bytes to identify the outer ZIP or CFB container, then validate the document structure before classifying it as XLSX or legacy XLS. XLSX requires `[Content_Types].xml`, `xl/workbook.xml`, and workbook relationships; XLS requires a CFB `Workbook` or `Book` stream with a valid BIFF BOF record. Generic ZIP/CFB files SHALL be rejected.
3. IF the file exceeds any **file limit** in `.kiro/steering/tech.md` THEN EXORCELL SHALL stop the import, discard any partial model, and show a plain-language message naming the limit.
4. IF the file cannot be parsed THEN EXORCELL SHALL show a plain-language error and SHALL NOT show partial findings.
5. WHEN a formula exceeds a **formula limit** (length, nesting depth) THEN EXORCELL SHALL still import the workbook and SHALL mark only that cell as `unsupported`, with the reason. Unsupported functions and constructs SHALL remain typed AST nodes and SHALL affect evaluation only when the evaluated path reaches them; an unsupported node in an untaken lazy `IF` branch SHALL NOT make the host formula unsupported.
6. THE "before parsing" file limits SHALL be checked before SheetJS is called. For XLSX this includes compressed size, ZIP64 rejection, entry count, central-directory size, declared per-entry and aggregate uncompressed sizes, worksheet-part count, actual per-entry and aggregate decompressed bytes, CRC-32, declared-versus-actual size equality, valid deflate streams, local-header/central-directory consistency for every entry including directories, data-descriptor consistency (with and without the optional signature), non-overlapping occupied byte ranges covering every local header, payload and descriptor, unique normalized names, and path-traversal rejection. Directory entries SHALL have zero compressed and uncompressed sizes and SHALL NOT set the data-descriptor flag. The "after parsing" limits (sheet count, non-empty cell count) SHALL be checked immediately after SheetJS returns and before any detector runs.

### Requirement 2: Privacy and local processing

**User Story:** As a user handling confidential data, I want proof that my file never leaves my device, so that I can trust the tool.

#### Acceptance Criteria

1. AFTER the application reports "ready" (all page scripts loaded AND the worker has posted `{ kind: 'ready' }`) THEN EXORCELL SHALL make zero network requests, including same-origin requests, during import, analysis, comparison, rule search, preview, export, replica loading, cancellation, and re-analysis in a recreated worker.
2. THE production build SHALL ship the Content Security Policy defined in `.kiro/steering/tech.md`, including `connect-src 'none'`, and SHALL load no remote fonts, scripts or assets.
3. THE interface SHALL display a visible "Processed locally: nothing uploaded" statement.
4. THE application SHALL NOT store workbook contents in localStorage, IndexedDB or cookies.
5. A Playwright test running against the production build SHALL record every network request from "ready" through **each** of these flows, and SHALL fail if any request is recorded: (a) import and analysis of a user file; (b) loading each replica; (c) source CSV comparison; (d) fix preview; (e) JSON and Markdown export and replica download; (f) a rule search, if Broken Rule ships; (g) cancelling a running analysis and analyzing again; (h) a worker start-up failure followed by Retry (simulated by patching `URL.createObjectURL` to throw on the first call via `page.addInitScript`, then verifying the app shows the failure reason and Retry button, Retry produces a working worker, the blocked fallback creates no network request, and zero network requests occur throughout).

### Requirement 3: Workbook view

**User Story:** As a user, I want to see my sheet with the suspicious cells highlighted, so that I can find problems at a glance.

#### Acceptance Criteria

1. WHEN analysis completes THEN EXORCELL SHALL render the selected sheet in a scrollable grid showing values and, on selection, the cell's formula.
2. WHEN a cell is part of a finding THEN EXORCELL SHALL highlight it with a color, an icon and an accessible text label naming the detector.
3. WHEN the user selects a finding THEN EXORCELL SHALL scroll the grid to its cells and outline every cell listed in its evidence.
4. WHEN a sheet has more than 10,000 non-empty cells THEN the grid SHALL remain responsive by rendering only visible rows (virtualization).

### Requirement 4: Range Ghost detector

**User Story:** As an analyst, I want to know when a SUM or AVERAGE silently leaves out part of its data, so that I do not publish a wrong number.

#### Acceptance Criteria

1. WHEN an aggregate formula takes a single one-dimensional range argument AND the data block containing that range extends beyond the range by at least one numeric cell at either end THEN EXORCELL SHALL report a Range Ghost finding.
2. WHEN reporting a Range Ghost finding THEN EXORCELL SHALL include in its evidence the range used, the suggested full range, the list of excluded cells with their values, and, if all involved formulas are in the supported subset, the current result and the result with the suggested range.
3. IF at least one sibling aggregate formula covers its own full data block while this one does not THEN the finding's confidence SHALL be `HIGH`; otherwise it SHALL be `MEDIUM`. A **sibling** is any aggregate formula (any of the six aggregate functions) on the same sheet, located in the same row as this formula (for column ranges) or the same column (for row ranges), whose range is parallel and starts at the same row (or column).
4. WHEN an aggregate range covers its entire data block THEN EXORCELL SHALL NOT report a Range Ghost finding for it.
5. WHEN the cells adjacent to a range are non-numeric (headers, text, blanks, errors) THEN EXORCELL SHALL NOT treat them as part of the data block.
6. A cell with a numeric value SHALL count as data whether it holds a constant or a formula, EXCEPT an aggregate formula whose range overlaps the block (a total or subtotal row), which SHALL end the block and SHALL NOT be reported as excluded data.

### Requirement 5: Imposter Cell detector

**User Story:** As a user, I want to know when one formula in a column was changed or overwritten, so that I can catch copy errors and hard-coded overrides.

#### Acceptance Criteria

1. A **formula run** SHALL be a contiguous sequence of at least 3 non-empty cells in one row or column in which formula cells make up at least two-thirds of all cells (formula density ≥ 2/3). Sequences below this density SHALL NOT be analyzed by this detector.
2. WHEN a formula run has a majority pattern shared by at least two-thirds of its formula cells AND a formula cell in the run has a different pattern THEN EXORCELL SHALL report an Imposter Cell finding for that cell.
3. WHEN a numeric constant (no formula) in a formula run has, as its nearest formula neighbour on each side within 2 cells, a cell with the majority pattern THEN EXORCELL SHALL report an Imposter Cell finding describing a hard-coded override.
4. WHEN reporting an Imposter Cell finding THEN EXORCELL SHALL include the majority pattern written back in A1 form for that cell (the expected formula), the actual content, and the cells that share the majority pattern.
5. WHEN every formula cell in a run shares the same pattern THEN EXORCELL SHALL NOT report any Imposter Cell finding for that run.
6. WHEN a few formulas are scattered among many constants (formula density below 2/3) THEN EXORCELL SHALL NOT report any of those constants as hard-coded overrides.
7. Imposter Cell findings SHALL have confidence `MEDIUM`, or `HIGH` when the run has at least 6 cells sharing the majority pattern.

### Requirement 6: Truncation Wraith detector

**User Story:** As a data owner, I want to know when records were silently cut off by a file-format limit, so that missing data does not go unnoticed.

#### Acceptance Criteria

1. WHEN a sheet's last non-empty row equals the row limit of its container type (65,536 for legacy XLS; 1,048,576 for XLSX) or its last non-empty column equals the column limit (256 for XLS; 16,384 for XLSX) THEN EXORCELL SHALL report a Truncation Wraith finding with confidence `HIGH` and wording "possible truncation".
2. WHEN the user provides a source file (CSV) for comparison THEN the comparison dialog SHALL ask for: the sheet; whether the CSV has a header row; optionally a key column on each side; and a **same-scope confirmation** checkbox (unchecked by default).
3. **What is proven vs what is inferred.** EXORCELL SHALL report two separate things for every comparison: (a) whether records are **missing** from the sheet relative to the source (a fact about the two files), and (b) the **likely cause**: `tail-cut` (proven by sequence matching: the sheet's records, in row order, are exactly the first records of the source, in source order, and every missing record comes after them; see design.md), `limit-hit` (the sheet also ends exactly at a format limit), or `unknown`. A cause SHALL always be labeled as inferred, never as proven.
4. **Key comparison:** keys SHALL be compared as **multisets** (with occurrence counts), not as sets, so that a duplicated source record missing once from the sheet is detected. For each key, `missing = max(0, sourceCount − sheetCount)`.
5. IF key columns are selected AND at least one key has `missing > 0` AND the same-scope confirmation is checked THEN EXORCELL SHALL report a Truncation Wraith finding with confidence `CONFIRMED` for "records missing from the sheet", stating the total missing count, listing up to 20 missing keys with their counts, and stating the inferred cause.
6. IF the same situation occurs WITHOUT the same-scope confirmation THEN the finding SHALL have confidence `HIGH` and SHALL state that confirming the scope is required to confirm the loss.
7. IF key columns are selected AND some keys occur more often in the sheet than in the source THEN EXORCELL SHALL report a `NOTE` listing up to 20 of them (the files may not cover the same scope).
8. **Count-only comparison:** IF no key columns are selected AND the source has more records than the sheet THEN EXORCELL SHALL report a finding with confidence `HIGH` at most (never `CONFIRMED`, even with the same-scope confirmation), stating the difference and suggesting key columns to confirm.
9. IF the sheet has more records than the source (count-only) THEN EXORCELL SHALL report a `NOTE` that the files may cover different scopes.
10. IF no key has `missing > 0` (key comparison) or the counts are equal (count-only) THEN EXORCELL SHALL show "no loss detected" (stating which method was used) and report no truncation finding.
11. WITHOUT a key comparison AND a same-scope confirmation, EXORCELL SHALL NOT describe records as confirmed missing.

### Requirement 7: Broken Rule detector

**User Story:** As a model owner, I want to state rules my spreadsheet must always obey and have the tool hunt for inputs that break them, so that hidden logic errors surface before someone relies on the model.

#### Acceptance Criteria

1. THE rule editor SHALL support three rule types: **Bounds** (every cell in a range lies within [min, max]), **Equals** (a target cell equals an expression over other cells, within a tolerance), and **Monotonic** (a target cell does not decrease when an input cell increases, all else fixed).
2. WHEN a Bounds or Equals rule is evaluated on the current values and fails THEN EXORCELL SHALL report a Broken Rule finding with confidence `CONFIRMED` and the failing cells and values.
3. WHEN the user declares input cells with numeric ranges and runs a search THEN EXORCELL SHALL use fast-check with a recorded seed to generate input values, recompute the dependent cells with the evaluator, and check the rule.
4. IF the search finds a violation THEN EXORCELL SHALL report a Broken Rule finding with confidence `CONFIRMED` containing the shrunk (minimal) counterexample inputs, the resulting values, and the seed needed to reproduce it.
5. IF any formula in the rule's evaluated dependency path is unsupported THEN EXORCELL SHALL refuse the search and state which cells and functions are unsupported. Unsupported nodes exclusively inside untaken lazy `IF` branches SHALL NOT block the search.
6. THE search SHALL stop after a configurable number of runs (default 500) and report "no counterexample found in N runs", never "rule proven".

### Requirement 8: Findings report

**User Story:** As a user, I want a clear list of what is wrong, why, and how sure the tool is, so that I can prioritize fixes.

#### Acceptance Criteria

1. WHEN analysis completes THEN EXORCELL SHALL list all findings sorted by confidence (`CONFIRMED`, `HIGH`, `MEDIUM`, `NOTE`), then by sheet order, row and column.
2. EACH finding SHALL show: detector name, confidence, location, a plain-language explanation of one to three sentences, and its evidence.
3. WHEN no findings exist THEN EXORCELL SHALL show a "no possessions found" state that also lists which detectors ran and what they do not cover.
4. THE user SHALL be able to export the findings as a JSON file and as a Markdown report, generated locally.
5. Running the analysis twice on the same file SHALL produce identical findings, order and IDs. Finding IDs SHALL be the first 16 hexadecimal characters of a SHA-256 hash over (detector, sheet, anchor cell, kind).

### Requirement 9: Non-destructive fix preview

**User Story:** As a user, I want to see what a fix would change before touching my file, so that I stay in control.

#### Acceptance Criteria

1. WHEN a finding has a suggested fix THEN EXORCELL SHALL offer an "Exorcise (preview)" action showing the cell's current and proposed formula and, where evaluable, the before/after values of affected cells.
2. Previewing a fix SHALL NOT modify the original file or the original workbook model. In every build, the model SHALL expose only read methods (no `Map`, `Set` or mutable array reachable by callers) and its cell objects SHALL be frozen. A test SHALL attempt to mutate the model through every public path (assigning properties, calling any reachable `set`/`delete`/`clear`/`push`, modifying returned collections) and SHALL verify that the original model is unchanged.
3. WHEN a fix is previewed THEN re-running the same detector on the preview model SHALL report no finding for that cell.
4. (Stretch) WHEN the user requests it THEN EXORCELL SHALL download a separate copy of the workbook with the selected fixes applied, named `<original>-exorcised.xlsx`.

### Requirement 10: Benchmark and measured accuracy

**User Story:** As a judge or skeptical user, I want measured detection accuracy, so that I can trust the tool's claims.

#### Acceptance Criteria

1. THE repository SHALL include a seeded generator that produces clean workbooks and workbooks with planted bugs **for every detector that ships in the submitted build**, with a machine-readable ground truth.
2. WHEN `npm run bench` runs THEN it SHALL compute true positives, false positives, false negatives, precision and recall for each shipped detector and write them, with the seed and generator version, to `docs/benchmark-results.md`.
3. THE README and the demo SHALL quote the benchmark numbers together with the statement that they come from synthetic planted-bug data.
4. A detector without benchmark results SHALL NOT ship in the submitted build, or SHALL be labeled "experimental, not measured" everywhere it appears. No unmeasured detector SHALL be presented as measured.
5. A detector SHALL be declared complete only when its unit tests, property tests, benchmark run and (where applicable) replica test all pass.

### Requirement 11: Illustrative incident replicas

**User Story:** As a viewer of the demo, I want to see EXORCELL catch errors like those behind real incidents, so that the impact is concrete.

#### Acceptance Criteria

1. THE module `src/demo/replicas.ts` SHALL build, in memory, a Reinhart–Rogoff-style replica: a small growth table where one AVERAGE covers rows 30–44 while the data runs to row 49, alongside sibling formulas that cover the full range.
2. THE same module SHALL build a PHE-style replica: a legacy XLS whose data stops exactly at row 65,536, plus a matching source CSV with a key column and more records.
3. WHEN the user clicks a replica button THEN EXORCELL SHALL generate the replica in the browser (no network request) and analyze it like an imported file; the user SHALL also be able to download the generated files.
4. WHEN either replica is analyzed THEN EXORCELL SHALL report the corresponding finding: Range Ghost `HIGH`; Truncation Wraith `HIGH` without a source, and `CONFIRMED` (missing records, inferred cause `tail-cut` + `limit-hit`) with the source CSV, key columns selected and the same-scope confirmation checked.
5. THE UI and README SHALL label both files as illustrative replicas and use the framing defined in `.kiro/steering/product.md`, with references from `docs/sources.md`.

### Requirement 12: Haunted, accessible interface

**User Story:** As a user, I want an interface that is memorable and still easy to read, so that the theme helps me rather than distracts me.

#### Acceptance Criteria

1. THE interface SHALL use a dark "haunted ledger" theme in which possessed cells glow and clean cells stay calm.
2. Text and essential UI elements SHALL meet WCAG 2.1 AA contrast.
3. EVERY color-coded state SHALL also be conveyed by an icon and a text label.
4. WHEN the user's system requests reduced motion THEN EXORCELL SHALL disable non-essential animation.
5. ALL actions SHALL be reachable by keyboard.

### Requirement 13: Performance

**User Story:** As a user with large files, I want analysis to finish quickly without freezing the page.

#### Acceptance Criteria

1. Analysis SHALL run in a Web Worker, and the UI SHALL show progress and remain interactive.
2. FOR a workbook with up to 300,000 non-empty cells, detectors 1–3 SHOULD complete within 10 seconds on a typical laptop.
3. THE user SHALL be able to cancel any running analysis or rule search at any time. Cancellation SHALL terminate the worker immediately via `worker.terminate()` and start a fresh **inline** worker (created from code in the main bundle, without any network request), regardless of whether the worker is busy. New work SHALL be sent only after the new worker posts `{ kind: 'ready' }`. Cancellation SHALL remain immediate; no cancel message is sent to the worker (a synchronous computation cannot process incoming messages).
4. EVERY worker request SHALL carry a `requestId`. Results whose `requestId` does not match the latest request SHALL be discarded. Any message whose `workerId` does not match the current worker instance SHALL also be discarded.
5. Each worker instance SHALL receive a `workerId` in an `init` message and SHALL answer `ready` with that `workerId`. A `ready` carrying any other `workerId` SHALL be ignored, and no request SHALL be sent before the current worker is ready.
6. IF the worker raises `error` or `messageerror` **before** `ready`, OR `ready` does not arrive within 10 seconds, THEN EXORCELL SHALL retry once automatically and, if that fails, SHALL show a visible failure state with the reason and a Retry button, and SHALL NOT wait indefinitely.
7. IF the worker raises `error` or `messageerror` **after** `ready` (including while a request is in progress), THEN EXORCELL SHALL: (a) mark the current `workerId` and `requestId` as stale and discard all further messages from them; (b) terminate the failed worker; (c) attempt one automatic restart applying the same 10-second ready timeout as R13.6; (d) if the restart succeeds, return to `ready`, surface the error reason as a visible inline message, and offer a user-controlled Retry action — the interrupted analysis SHALL NOT be replayed automatically; (e) if the restart fails, enter the visible `failed` state with the reason and a Retry button. A protocol-level `{ kind: 'error'; requestId }` message (a typed result for one request) is distinct from a browser `Worker error` event (a process crash): only the latter triggers this recovery sequence. The `WorkerClient` SHALL listen for `error` and `messageerror` on every worker instance from the moment it is constructed until it is terminated, not only during startup.

### Requirement 14: Evaluator semantics

**User Story:** As a user, I want any recomputed number to be one the tool truly computed, so that I never act on a plausible-looking guess.

#### Acceptance Criteria

1. THE evaluator SHALL implement the semantics for blanks, text, booleans, errors and cached values defined in `.kiro/steering/tech.md`.
2. IF a cell's formula, or any cell it depends on along the evaluated recompute path, reaches an unsupported construct (unknown function, array formula, defined name, external link, cycle) THEN its evaluated result SHALL be `Unsupported(reason)`, and dependent results SHALL also be `Unsupported` unless the dependency occurs exclusively in an untaken lazy `IF` branch.
3. EXORCELL SHALL NOT display an `Unsupported` result as a number, and SHALL show the reason instead.
4. WHEN a workbook is imported THEN EXORCELL SHALL compare the evaluator's output with the cached values of supported formula cells, and SHALL show the agreement rate in a diagnostics panel.
5. IF the agreement rate on a sheet is below 99% THEN EXORCELL SHALL mark impact numbers and rule searches on that sheet as "low confidence".
6. `IF` SHALL evaluate lazily (only the chosen branch), `IFERROR` SHALL catch only Excel errors and SHALL NOT turn `Unsupported` into its fallback, and `ROUND` SHALL implement the BigInt decimal coefficient algorithm defined in `.kiro/steering/tech.md`: it normalises `x` to 15 significant digits using the ECMAScript `toPrecision` tie rule (nearest coefficient; exact ties choose the larger coefficient for the positive magnitude), extracts the integer coefficient `M` and exponent `E`, computes `shift = E + n`, performs the rounding split entirely in BigInt (Cases A–D), then converts the rounded coefficient to a Number using the exact decimal scientific-notation string in `tech.md` and `Number(numStr)` — never by multiplying `Number(k) * Math.pow(10, -n)`, which underflows to zero when `n` is large and positive. The result is `#NUM!` if `Number(numStr)` is not finite. If the decimal rounding coefficient is exactly zero, preserve signed zero (`sign < 0 ? -0 : +0`). If a non-zero decimal result converts to either zero or a non-zero binary64 subnormal (`0 < abs(Number(numStr)) < 2.22507385850721E-308`), return positive zero at the worksheet boundary, regardless of input sign. Only normal finite non-zero results return `sign × Number(numStr)`. Returning `x` unchanged on any overflow condition is not permitted. All required test cases in tech.md, including `ROUND(1.2345678901234567E-300,309)=1.23456789E-300`, `ROUND(1.7E+308,-308)=#NUM!`, `ROUND(1E-320,330)=0`, `ROUND(1E-320,324)=0`, `ROUND(5E-324,324)=0`, and `ROUND(-1E-320,330)=0`, `ROUND(2.22507385850721E-308,308)=0` (non-zero decimal result converts to a subnormal and is flushed to positive zero), `ROUND(1234567890123445,-1)=1234567890123450`, and `ROUND(1000000000000005,-1)=1000000000000010`, SHALL pass. Before evaluating worksheet values, EXORCELL SHALL canonicalize non-zero finite numeric values with `0 < abs(x) < 2.22507385850721E-308` to positive zero. This canonicalization SHALL apply to imported values and computed formula results. EXORCELL SHALL preserve the IEEE negative-zero sign when present; negative zero is distinct from subnormal underflow. The independent oracle SHALL decode binary64 inputs to exact rationals and perform 15-digit normalization using BigInt quotient/remainder arithmetic; it SHALL NOT call `toPrecision` or `toExponential`.

### Requirement 15: Reproducible build

**User Story:** As a judge, I want to rebuild the exact submitted app, so that I can verify the results.

#### Acceptance Criteria

1. ALL dependencies SHALL be pinned to exact versions, and `package-lock.json` SHALL be committed with integrity hashes.
2. `docs/dependencies.md` SHALL list every **runtime dependency** (any package bundled into the production build) with its version and license. Dev-only dependencies (Vitest, Playwright, TypeScript, the Vite build toolchain) are excluded unless they are also used in the production bundle. `fast-check` counts as a runtime dependency if Broken Rule ships in the production build. The file SHALL be updated whenever a dependency is added, removed, or version-bumped; the implemented Kiro hook on `package.json`/`package-lock.json` save SHALL remind the developer to update it.
3. A clean `npm ci && npm run build && npm test` SHALL succeed on the submitted commit.
