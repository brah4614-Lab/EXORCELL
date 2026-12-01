# Design Document: EXORCELL MVP

**Revision:** r2.7 (2026-11-30), see `docs/spec-changelog.md`

## Overview

EXORCELL is a static single-page app. At startup it creates the analysis Web Worker by calling the constructor supplied to `WorkerClient` (in production, the Vite `?worker&inline` constructor; in tests, a fake). The constructor builds a fresh Blob URL from code embedded in the main bundle — no network request is made. The client sends `init`, waits for the matching `{ kind: 'ready' }` message, and only then reports **ready**; from that point no network request is allowed, even when the worker is recreated. The user drops a workbook (or clicks a replica button, which generates one in memory). The main thread reads the bytes and sends them to the worker. The worker checks all required resource limits — **no XLSX file may be passed to SheetJS before every ZIP central-directory and resource-limit check passes** — builds an immutable workbook model, runs the detectors and returns findings. The UI renders a haunted grid, a findings list and fix previews.

```
 File (bytes) ──► fileType (container + document structure) ──► guards (bounded ZIP integrity/resource checks) ──► importWorkbook (SheetJS) ──► WorkbookModel (frozen)
                                                                              │
                         ┌───────────────┬──────────────┬─────────────┬───────┴────────┐
                         ▼               ▼              ▼             ▼                ▼
                    rangeGhost     imposterCell     truncation     rules (fast-check)  deps/evaluator
                         └───────────────┴──────┬───────┴─────────────┘
                                                ▼
                                    Finding[] (sorted, deterministic IDs)
                                                ▼
                         UI: Grid · FindingList · FindingCard · FixPreview · Export
```

## Architecture

| Layer | Responsibility | Pure? |
|---|---|---|
| `io/` | Bytes → model. Container detection, SheetJS mapping, CSV parsing for comparison | Yes (no DOM) |
| `core/` | A1/R1C1 utilities, formula parser, evaluator, dependency graph | Yes |
| `detectors/` | Model → findings | Yes |
| `findings/` | Types, IDs, sorting, export (JSON/Markdown) | Yes |
| `worker/` | Orchestration, progress messages, cancellation | No (worker messaging) |
| `ui/` | React components, theme, accessibility | No |

**Worker protocol.** Every operation request and its corresponding response carry `requestId`. The initialization handshake is the explicit exception: `init` and `ready` carry `workerId` only and do not carry `requestId`.

```ts
type ToWorker =
  | { kind: 'init'; workerId: string }               // first message to every new worker
  | ({ requestId: string } & (
  | { kind: 'analyze'; fileName: string; bytes: ArrayBuffer; options: AnalyzeOptions }
  | { kind: 'compareSource'; sheet: string; csvText: string; hasHeader: boolean;
      sourceKeyColumn?: number; sheetKeyColumn?: number; sameScopeConfirmed: boolean }
  | { kind: 'searchRule'; rule: Rule; inputs: InputSpec[]; runs: number; seed: number }
  | { kind: 'previewFix'; findingId: string }
));

type FromWorker =
  | { kind: 'ready'; workerId: string }            // reply to init, echoing its workerId; no requestId
  | ({ requestId: string } & (
  | { kind: 'progress'; stage: string; pct: number }
  | { kind: 'result'; summary: ModelSummary; findings: Finding[] }
  | { kind: 'preview'; findingId: string; changes: CellChange[] }
  | { kind: 'error'; message: string }             // typed protocol error for one request (not a crash)
));
```

**WorkerClient constructor injection.** `WorkerClient` (`src/worker/client.ts`) receives the worker constructor as a parameter:
```ts
class WorkerClient {
  constructor(private WorkerCtor: new () => Worker) { … }
  private spawn(): Worker { return new this.WorkerCtor(); }
}
```
The production application passes the Vite inline worker constructor: `new WorkerClient(AnalyzeWorker)` from `App.tsx`. Tests pass a fake constructor that can fail, hang, answer with the wrong `workerId`, or crash at any point. This design is required for Property 16's deterministic fake-worker test.

**State machine.** States: `starting` (initial, and after restart begins) → `ready` → `busy` → `ready`; `restarting` (synonym for `starting` after a cancel); `failed`. Transitions:

| From | Event | To | Action |
|---|---|---|---|
| `starting` / `restarting` | `ready` with correct `workerId` | `ready` | — |
| `starting` / `restarting` | `ready` with wrong `workerId` | *(ignored)* | discard |
| `starting` / `restarting` | `error` / `messageerror` / 10 s timeout | *(retry once)* | terminate, construct new instance with new `workerId`; if second failure → `failed` |
| `ready` | send request | `busy` | — |
| `busy` | `result` / `error` (protocol) with current `requestId` | `ready` | surface result or error; offer Retry if error |
| `busy` | any message with stale `requestId` or `workerId` | *(ignored)* | discard |
| `busy` | `error` / `messageerror` (browser Worker event — crash) | `restarting` | (a) mark `workerId`+`requestId` stale; (b) terminate worker; (c) restart with new `workerId`; (d) on restart success → `ready` + show error reason + user-controlled Retry; (e) on restart failure → `failed` |
| `busy` | cancel | `restarting` | `terminate()` + new constructor call + new `workerId`; wait for `ready` with 10 s timeout |
| any | constructor throws | `restarting` / `failed` | caught as startup failure |

The **10-second ready timeout** applies to every transition that enters `starting` or `restarting`. Cancelled analysis and crashed workers both use the same restart path.

**Cancellation.** There is no `cancel` message: a synchronous computation cannot read messages until it finishes, and `progress` messages do not yield to incoming messages. Instead, `WorkerClient`:
1. calls `worker.terminate()` (immediate, even mid-computation) and marks the current `requestId` and `workerId` as stale;
2. calls `new this.WorkerCtor()`. It builds a new Blob URL from the code embedded in the bundle (Vite revokes it after load); nothing is fetched. We never cache or reuse a Blob URL;
3. generates a new `workerId`, sends `init`, sets the UI state to `restarting` and waits for `ready` with that `workerId` within 10 seconds before sending any new request;
4. drops any message whose `requestId` or `workerId` is not current.

**Post-ready crash recovery.** If `error` or `messageerror` fires on the Worker object after the `ready` handshake (a browser-level crash, not a protocol `{ kind: 'error' }` message):
1. Mark the current `workerId` and `requestId` as stale.
2. Terminate the failed worker.
3. Attempt one automatic restart (same path as cancellation, same 10-second timeout).
4. On restart success: transition to `ready`, show the error reason as a visible inline message, offer a user-controlled Retry button. Do **not** replay the interrupted analysis automatically.
5. On restart failure: enter `failed` state with the reason and a Retry button.
The `WorkerClient` attaches `error` and `messageerror` listeners immediately after construction and keeps them for the worker's entire lifetime.

**Start-up failure.** The client catches exceptions from the constructor call itself, and listens to `error` and `messageerror` from the moment the worker is constructed. If either fires before `ready`, or `ready` has not arrived after 10 seconds, the client terminates that worker, retries once with the same 10-second window, and on a second failure moves to `failed`: the UI shows the reason and a Retry button; all analysis actions are disabled. The same timeout and retry logic applies to the `restarting` state.

`progress` messages are informational only (every ~10,000 cells or 50 fast-check runs). Cooperative cancellation was considered and rejected: it would require every long loop to yield to the event loop. Termination is guaranteed by the browser.

**Vite inline worker and CSP.** When `new this.WorkerCtor()` runs (Vite `?worker&inline`), Vite's generated code creates a Blob URL from the code already decoded in the main bundle's memory, passes it to `new Worker(url)`, and immediately revokes it. No network request is made. `worker-src blob:` in the CSP covers this URL scheme. `data:` and `'unsafe-inline'` are not added to `worker-src`. If `URL.createObjectURL` fails (e.g., memory pressure), the Worker constructor throws, the error is caught as a startup failure, and the app enters the recovery path without making any network request. This behavior is verified by the Playwright test in R2.5(h). The pinned Vite 5.x patch version and the actual generated runtime for `?worker&inline` must be inspected at project setup to confirm Blob-URL behavior before relying on the CSP.

## Data Models

```ts
type ContainerType = 'xlsx' | 'xls' | 'unknown';

interface CellModel {                 // always created with Object.freeze
  readonly row: number;               // 0-based
  readonly col: number;               // 0-based
  readonly value: number | string | boolean | null | Readonly<{ error: string }>;
  readonly formula?: string;          // A1 text without leading '='
  readonly pattern?: string;          // relative R1C1 normalized formula (computed at import)
  readonly unsupported?: readonly string[]; // unsupported functions or formula-limit reasons
}

interface Limits { maxRows: number; maxCols: number }  // 65536/256 or 1048576/16384

// Sheet and WorkbookModel are read-only classes with private storage;
// see "Immutability (all builds)" below. No Map, Set or mutable array is ever exposed.

type Confidence = 'CONFIRMED' | 'HIGH' | 'MEDIUM' | 'NOTE';
type DetectorId = 'range-ghost' | 'imposter-cell' | 'truncation' | 'broken-rule';

interface Finding {
  id: string;               // deterministic: hash(detector, sheet, anchor cell, kind)
  detector: DetectorId;
  confidence: Confidence;
  sheet: string;
  anchor: string;           // A1 address of the main cell
  cells: string[];          // all A1 addresses involved
  title: string;            // spooky title
  explanation: string;      // plain language, 1–3 sentences
  evidence: Record<string, unknown>; // detector-specific, JSON-serializable
  suggestedFix?: { cell: string; from: string; to: string };
  impact?: { cell: string; before: number | string; after: number | string };
}
```

Finding IDs: `sha256(detector | sheet | anchor | kind)`, first 16 hex characters. Sorting: confidence rank → sheet index → row → column → detector.

**Immutability (all builds).** `Object.freeze` does not stop `Map.prototype.set`, so the model never exposes a `Map`. Instead:

```ts
class Sheet {
  readonly name: string;
  readonly lastRow: number;
  readonly lastCol: number;
  #cells: Map<string, CellModel>;            // private: unreachable from outside the class
  getCell(row: number, col: number): CellModel | undefined;
  cellsInRow(row: number): readonly CellModel[];      // new frozen array per call
  cellsInColumn(col: number): readonly CellModel[];
  *entries(): IterableIterator<CellModel>;            // yields frozen cells
}
class WorkbookModel {
  readonly fileName: string; readonly container: ContainerType; readonly limits: Readonly<Limits>;
  readonly sha256: string;
  #sheets: Sheet[];
  sheet(name: string): Sheet | undefined;
  sheets(): readonly Sheet[];                         // frozen copy
}
```
Every `CellModel` is created with `Object.freeze` (and its `value` object, if any) in every build. The model instance itself is frozen after construction. Fix previews and rule searches use `Overlay`, which wraps a `WorkbookModel` and a private `Map` of changed cells, exposing the same read API.

## Resource guards (`io/guards.ts`)
Two kinds of limits, exactly as tabled in `.kiro/steering/tech.md`:

**File limits (stop the import)**
- *Stage A, before SheetJS:* file size ≤ 25 MB. For XLSX: locate the End-of-Central-Directory record; reject ZIP64; entry count ≤ 10,000; central-directory size ≤ 10 MB; declared uncompressed size per entry and aggregate ≤ 200 MB; worksheet parts ≤ 50. Then use a bounded streaming inflater to verify actual per-entry and aggregate decompressed-byte budgets (200 MB each), declared-versus-actual size equality and CRC-32. Reject malformed/truncated streams, local-header/central-directory disagreement, overlapping compressed-data ranges, duplicate normalized names and path traversal. Pin the Unicode version used by NFC and Default Case Folding; add regression fixtures for multi-code-point folds (e.g. sharp s) and sigma variants so locale/runtime differences cannot change duplicate detection. Abort immediately on budget exceedance and retain no inflated payloads. SheetJS MUST NOT run until every check succeeds. CSV: size ≤ 50 MB.
- *Stage B, right after SheetJS returns, before building the model:* sheets ≤ 50, non-empty cells ≤ 2,000,000. CSV: rows ≤ 2,000,000. On failure, the parsed data is dropped and no detector runs.
- **Security requirement:** an XLSX file MUST NOT be passed to SheetJS until all Stage A checks pass. A file-size-only stub is not an acceptable intermediate state for the import path; if Stage A is incomplete the import endpoint remains closed. Other modules (parser, model, detectors) may be developed independently against hand-built fixtures.
- Each failure is a typed `LimitExceeded { stage, limit, value, max }` that the UI turns into a plain message.

**Formula limits (mark one cell `Unsupported`, import continues)**
- Formula length > 8,192 characters, or parser nesting depth > 64 → that cell gets `unsupported: ['formula-too-long' | 'formula-too-deep']`. This is not a `LimitExceeded`.

## XLSX preflight integrity and container identification

Magic bytes identify only the outer container. For CFB, inspect the directory and require a `Workbook` or `Book` stream with a valid BIFF BOF record before classifying as XLS. For ZIP, require `[Content_Types].xml`, `xl/workbook.xml`, and workbook relationships before classifying as XLSX. Generic CFB/ZIP files are not Excel workbooks.

The Stage-A ZIP preflight uses `@zip.js/zip.js` 2.25.1 as the selected candidate (BSD-3-Clause), subject to the security acceptance gate below. Import from `@zip.js/zip.js/lib/zip-core-native.js` (not the package root, which selects the ZIP filesystem/WASM build); configure `useWebWorkers: false`; construct `ZipReader` with `useWebWorkers: false`; call `getEntries()` with `strictness: 'strict'`, `filenameValidation: 'strict'`, `checkAmbiguity: true` and a deterministic `normalizeFilename` callback (Unicode NFC, then the Unicode Default Case Folding mapping from a pinned Unicode version, then NFC again (NFC → Default Case Folding → NFC); use the default non-Turkic mapping; do not substitute locale-sensitive `toLocaleLowerCase()` or assume JavaScript `toLowerCase()` is full case folding). `normalizeFilename` alone does not reject duplicates; `checkAmbiguity: true` is required to detect collisions after normalization. For each regular file entry call `getData()` with `useWebWorkers: false`, `strictness: 'strict'`, `checkCrc32: true` and `checkOverlappingEntry: true`, streaming to a custom bounded `WritableStream` that counts actual per-entry and aggregate output and aborts immediately at 200 MB; compare actual bytes with declared `uncompressedSize`. Do not use in-memory `Uint8ArrayWriter`/`BlobWriter` or concurrent extraction. The strict `getData()` validation compares local-header filename, flags, compression method, CRC and sizes; path traversal and unsafe names are rejected, never repaired silently. Strict mode rejects ambiguous archive structures and local-header mismatches. The public TypeScript `DirectoryEntry` type does not expose `getData()`, so zip.js's `checkOverlappingEntry` cannot be the sole all-entry range validator. The independent Stage-A preflight MUST parse every local header and data descriptor, compute complete occupied ranges for every central-directory entry (including directories), and reject any out-of-bounds or overlapping range. Parse and validate both legal data-descriptor forms (with and without the optional signature) and require descriptor CRC/sizes to match the central directory. Directory entries MUST have zero compressed/uncompressed sizes and no data-descriptor flag; reject otherwise. For every regular file entry, also process `getData()` sequentially with `checkOverlappingEntry: true` as defense in depth. A separate bounded EOCD/central-directory preflight MUST reject ZIP64 and enforce the 10,000-entry, 10 MB central-directory and declared-size limits before inflation, because zip.js supports ZIP64 and does not verify declared sizes before reading. Confirm CRC-32, data-descriptor consistency, and truncated-stream failures. No workbook reaches SheetJS until all checks pass. This is a candidate integration contract, not evidence of security; adversarial tests, peak-memory evidence and a production-build network-silence check proving no WASM or worker asset is fetched are mandatory.

## Components and Algorithms

### A1 and R1C1 (`core/a1.ts`, `core/r1c1.ts`)
- `parseA1('$B$7')` → `{ row: 6, col: 1, absRow: true, absCol: true }`; `formatA1` is its inverse.
- Pattern normalization: tokenize the formula; replace every relative reference with an offset from the host cell (`R[-1]C[0]`), keep absolute parts as absolute (`R5C[2]`), uppercase function names, strip whitespace. Two cells share a pattern exactly when one formula is a fill-copy of the other.

### Formula parser and evaluator (`core/parser`, `core/evaluator`)
- Precedence-climbing parser over tokens: numbers, strings, booleans, refs, ranges, sheet-qualified refs, operators, function calls, parentheses.
- Unknown function → typed AST node `Unsupported(name)`. The host formula is not marked unsupported solely because this node exists in an untaken lazy branch; propagate `Unsupported` only if evaluation reaches it. Formula length/depth limit violations remain import-time cell-level Unsupported.
- The evaluator interprets the AST against a value lookup `(sheet, row, col) → Value`, where `Value = number | string | boolean | Blank | ExcelError | Unsupported`. It follows the semantics table in `.kiro/steering/tech.md` exactly.
- It recomputes only the dependency cone of the cells it is asked about, memoized, with cycle detection. Cells outside the cone use the cached value from the file.
- `Unsupported(reason)` is a value, not an exception. Ordinary operations propagate it when evaluated; lazy `IF` evaluates only its condition and selected branch, so an `Unsupported` node in the untaken branch is never evaluated or propagated. The UI renders reached Unsupported values as "cannot evaluate: <reason>", never as a number.
- **Worksheet numeric boundary:** immediately after import and whenever a computed value enters the workbook value model, canonicalize non-zero finite values with `0 < abs(x) < 2.22507385850721e-308` to positive zero; preserve exact IEEE `-0` unchanged. Apply this before detector and formula-dependency use. This implements the documented Excel worksheet numeric domain.
- **ROUND implementation.** ROUND uses the BigInt decimal coefficient algorithm defined in full in `tech.md`. The evaluator never uses `Number(k) * Math.pow(10, -n)` for ROUND; instead it constructs the exact decimal scientific-notation string for `k × 10^(-n)` from `k.toString()` and `n`, then calls `Number(numStr)` for a single correctly-rounded conversion. This prevents both intermediate overflow (addressed in r2.4) and intermediate underflow to zero when `Math.pow(10, -n) = 0` for large positive `n` (addressed in r2.5). If `Number(numStr)` is not finite, ROUND returns the Excel error `#NUM!`, which propagates as an Excel error (not `Unsupported`). Returning `x` unchanged on any overflow or underflow condition is not permitted.
- **Calibration:** at import, for every supported formula cell that has a cached value, compare evaluator output with the cached value (relative tolerance 1e-9; strings and booleans exact; `#NUM!` matches the cached `#NUM!` error). The agreement rate per sheet is shown in a diagnostics panel. Below 99%, impact numbers and rule searches on that sheet are labeled "low confidence".

### Detector 1: Range Ghost (`detectors/rangeGhost.ts`)
0. Pre-index each sheet once: build numeric data-block boundaries and aggregate-formula indexes keyed by orientation, anchor row/column and range start. Reuse these indexes for candidate formulas; do not rescan the used range for every aggregate candidate. Benchmark dense-formula sheets against non-empty cell count and aggregate formula count.
1. For each formula cell whose AST root is an aggregate call with exactly one argument that is a 1-D range `R` (vertical or horizontal) on the same sheet:
2. Find the data block: from `R`'s first cell, walk outward along `R`'s axis, before the start and after the end, while the next cell has a numeric value (constant **or** formula). The walk stops at: a text, blank, boolean or error cell; or an aggregate formula whose range overlaps the block (total/subtotal row), which is never counted as excluded data.
3. If the block extends beyond `R` by `k ≥ 1` cells at either end → finding. `excluded` = those cells; `suggested` = the block range.
4. Sibling check (Requirement 4.3): collect all aggregate formulas (any of the six functions) on the same sheet in the same row (for vertical `R`) or column (for horizontal `R`), across the sheet's used range, whose single range argument is parallel to `R` and starts at the same row (or column). If at least one sibling covers its own full data block while this one does not → `HIGH`, else `MEDIUM`. The sibling list goes into the evidence.
5. Impact: if the formula and its precedents are supported, evaluate with `R` and with `suggested`.
6. Suggested fix: replace the range text in the formula with `suggested`, preserving `$` markers.

### Detector 2: Imposter Cell (`detectors/imposterCell.ts`)
1. For each column, then each row, split cells into maximal sequences of contiguous non-empty cells.
2. Keep a sequence as a **formula run** only if it has ≥ 3 cells AND `formulaCells / allCells ≥ 2/3` (density). Discard other sequences entirely; this prevents a few formulas among many constants from turning those constants into findings.
3. Majority pattern `P` = most frequent pattern among the run's formula cells. Require `count(P) ≥ 2` and `count(P) / formulaCells ≥ 2/3`; otherwise no finding for the run.
4. Formula cells with pattern ≠ `P` → finding (kind `inconsistent`).
5. A numeric constant → finding (kind `hardcoded`) only if its nearest formula neighbour on each side lies within 2 cells and both neighbours have pattern `P`.
5. Expected formula = `P` rendered back to A1 at the imposter's position.
6. Confidence: `HIGH` if `count(P) ≥ 6`, else `MEDIUM`.
7. De-duplicate: a cell flagged in both its row and its column scan yields a single finding (column scan wins).

### Detector 3: Truncation Wraith (`detectors/truncation.ts`)
- **Limit signal:** if `sheet.lastRow + 1 === limits.maxRows` or `sheet.lastCol + 1 === limits.maxCols` → finding `HIGH`, kind `limit-reached`, wording "possible truncation". Evidence: container type, limit, last row/col.
- **Source comparison** (on request): parse the CSV (RFC 4180; `hasHeader` from the dialog). Sheet records = non-empty rows below the header row. Keys are compared as trimmed strings, as **multisets**: `srcCount[k]`, `sheetCount[k]`; `missing[k] = max(0, srcCount[k] − sheetCount[k])`; `extra[k] = max(0, sheetCount[k] − srcCount[k])`; `totalMissing = Σ missing[k]`.

| Keys selected? | Same scope confirmed? | Situation | Result |
|---|---|---|---|
| Yes | Yes | `totalMissing > 0` | `CONFIRMED` "records missing from the sheet": total, first 20 keys with counts, inferred cause |
| Yes | No | `totalMissing > 0` | `HIGH`, same evidence, "confirm the files cover the same scope to confirm the loss" |
| Yes | either | some `extra[k] > 0` | additional `NOTE`, first 20 extra keys ("files may not cover the same scope") |
| Yes | either | `totalMissing = 0` | "no loss detected (key multiset comparison)", no finding |
| No | either | source count > sheet count | `HIGH` at most, "record count mismatch", difference, suggestion to select keys |
| No | either | sheet count > source count | `NOTE`, "files may cover different scopes" |
| No | either | counts equal | "no loss detected (count only)", no finding |

**Inferred cause** (always labeled "inferred"):
- `tail-cut`, by **sequence matching** (keys in record order, duplicates kept): let `src` be the source key sequence and `sh` the sheet key sequence (rows top to bottom). `tail-cut` holds if and only if `sh.length < src.length` and `sh[i] === src[i]` for every `i < sh.length`, i.e. the sheet is an exact prefix of the source. If the sheet is the source with records reordered, removed from the middle, or interleaved, the cause is not `tail-cut` (even when the multiset difference equals the last records). This check is O(n) and needs no extra memory beyond the two sequences.
- `limit-hit`: the sheet's last non-empty row or column equals the container limit.
- Both can apply. Otherwise `unknown`.

Duplicate keys are no longer only a warning: the multiset comparison accounts for them, and the evidence shows the number of duplicated keys on each side.

### Detector 4: Broken Rule (`detectors/rules.ts`)
```ts
type Rule =
  | { type: 'bounds'; range: string; min?: number; max?: number }
  | { type: 'equals'; target: string; expression: string; tolerance: number }
  | { type: 'monotonic'; target: string; input: string; direction: 'nondecreasing' | 'nonincreasing' };
interface InputSpec { cell: string; min: number; max: number; integer?: boolean }
```
- **Static check:** evaluate the rule on current values.
- **Search:** fast-check `fc.assert(fc.property(arbitraries..., check), { seed, numRuns })`, with arbitraries built from `InputSpec`. For each sample: copy-on-write value overlay, recompute the dependency cone of the target with the evaluator, check the rule. Monotonic: sample a base vector and a positive delta for `input`, compare the two targets.
- On failure, fast-check returns the shrunk counterexample, and the seed and path are stored in the evidence so the user can reproduce it.
- Precondition: every node reached along the target's evaluated dependency path is supported; an unsupported node exclusively in an untaken lazy `IF` branch is not reached and does not block the search. Otherwise refuse with the list of reached unsupported cells and functions.

### Fix preview (`worker`, `ui/FixPreview.tsx`)
Build an overlay model (copy-on-write map over the original), apply `suggestedFix`, recompute affected cells, return `CellChange[]`. Re-run the originating detector on the overlay to confirm the finding disappears (Requirement 9.3). Stretch: write a patched copy via SheetJS `writeFile`.

### Replicas (`src/demo/replicas.ts`)
- `buildRRReplica(): Uint8Array`: an XLSX built with SheetJS in memory. Header row, country rows 30–49 with growth values, a summary row with `AVERAGE(L30:L44)` in column L and sibling `AVERAGE(x30:x49)` formulas in the neighbouring columns. Values are illustrative, not the original data.
- `buildPHEReplica(): { xls: Uint8Array; csv: string }`: a legacy XLS (`bookType: 'biff8'`) with a header and data through row 65,536 (a key column `TestId` plus a few fields), and a CSV with the same records plus additional records. **The XLS rows (rows 2–65,536, in row order) must appear as the first records of the CSV in the same order, with the same key values; additional CSV records follow after them. The XLS key sequence must therefore be a strict prefix of the CSV key sequence.** This ordering is required so that `tail-cut` is correctly inferred by the detector.
- **Generation performance.** Building a 65,536-row BIFF8 workbook with SheetJS may take several seconds. Measure actual generation time on a representative laptop during development before choosing a threading strategy. If synchronous main-thread generation blocks the UI for an unacceptable duration (a spinner cannot update), run generation inside the analysis worker and emit a progress/completion message; otherwise a main-thread 'Generating replica…' spinner is acceptable. Do not state a specific time range in this document; measure it.
- The app calls these functions directly (no fetch). `scripts/makeReplicas.ts` calls the same functions to write files to `demo-files/`. Generation is deterministic (seeded).

### UI (`ui/`)
- **Layout:** drop zone (first screen) → three panes: haunted grid (center), findings list (right), detail and preview drawer (bottom).
- **Theme "Haunted Ledger":** near-black background, parchment-tinted text, cells as faint ledger lines. Possessed cells get a pulsing ember glow (static outline under reduced motion) plus an icon: 👻 Range Ghost, 🎭 Imposter, ✂️ Truncation, 🔮 Broken Rule. Confidence badges in text.
- **Hero copy:** "Your spreadsheet is haunted. Let's prove it."
- Local-processing badge always visible.
- **Grid:** virtualized rows with fixed row height, column widths from the sheet when available.

## Correctness Properties

*A property is a characteristic that should hold for all valid inputs. These properties are intended to be implemented as property-based tests (Kiro Correctness / fast-check).*

**Property 1: A1 round trip.** For any valid row (0–1,048,575), column (0–16,383) and absolute flags, `parseA1(formatA1(x))` equals `x`. *Validates: Requirement 1.1*

**Property 2: Pattern invariance under fill-copy.** For any supported formula with relative references and any offset `(dr, dc)` that keeps the references in bounds, the pattern of the original at its host equals the pattern of the shifted formula at the shifted host. *Validates: Requirement 5.1, 5.4*

**Property 3: Range Ghost, no false alarm on full coverage.** For any column of `n ≥ 2` numeric values bounded by non-numeric cells and an aggregate over exactly that block, Range Ghost reports nothing. *Validates: Requirement 4.4, 4.5*

**Property 4: Range Ghost, planted shortfall is found.** For any numeric block of length `n ≥ 3` and any aggregate over a contiguous sub-range missing `k ≥ 1` cells at the start or the end, Range Ghost reports exactly one finding for that formula, and its suggested range equals the full block. *Validates: Requirement 4.1, 4.2*

**Property 5: Total rows are not data; computed cells are.** For any block followed by an aggregate over the block, an aggregate over the full block is not reported as excluding that total cell. And for any block where some cells are numeric non-aggregate formulas, an aggregate that omits one of them is reported. *Validates: Requirement 4.6*

**Property 6: Imposter, exactly the deviant.** For any formula run of length `m ≥ 4` sharing one pattern, replacing one interior cell with a different pattern or a constant yields findings for exactly that cell; with no replacement, no findings. *Validates: Requirement 5.2, 5.3, 5.5*

**Property 6b: Sparse formulas raise no imposters.** For any sequence of `n ≥ 3` non-empty cells in which formulas make up less than two-thirds of the cells (for example, two identical-pattern formulas at the ends of a column of constants), the detector reports no finding for that sequence. *Validates: Requirement 5.1, 5.6*

**Property 7: Truncation comparison is exact and honest.** For any source key multiset `S` and sheet key multiset `T` (keys may repeat):
- `totalMissing` equals the multiset difference size `Σ max(0, S[k] − T[k])`; every listed key has `S[k] > T[k]` with the listed count.
- Example that must be caught: source `[A, A, B]`, sheet `[A, B]` → `totalMissing = 1`, key `A`.
- A `CONFIRMED` finding exists **if and only if** keys are selected, `sameScopeConfirmed` is true and `totalMissing > 0`. With `totalMissing > 0` but no scope confirmation, the confidence is `HIGH`.
- Without keys selected, no finding is ever `CONFIRMED`, whatever the scope confirmation.
- `tail-cut` is inferred **if and only if** the sheet key sequence is a strict prefix of the source key sequence. Must-hold cases: source `[A,B,C,D]`, sheet `[A,B]` → `tail-cut`; sheet `[B,A]` (reordered) → not `tail-cut`; sheet `[A,C]` (middle removed) → not `tail-cut`; source `[A,A,B]`, sheet `[A,A]` → `tail-cut`; source `[A,B,A]`, sheet `[A,A]` → not `tail-cut`. The cause is always labeled "inferred".
*Validates: Requirement 6.3–6.11*

**Property 8: Evaluator matches a reference.** For any randomly generated expression tree over the supported numeric operators and functions with finite inputs, the evaluator result equals a direct TypeScript reference implementation (or both are the same error). *Validates: Requirement 7.3*

**Property 9: Counterexamples are real.** For any rule search that reports a counterexample, re-evaluating the model with the counterexample inputs violates the rule. *Validates: Requirement 7.4*

**Property 10: Non-mutation.** For any workbook, the input bytes' SHA-256 and a deep snapshot of the original model are unchanged after analysis and after any fix preview. In addition, for any sequence of attempted mutations through every public path (property assignment on the model, sheets and cells; calling `set`, `delete`, `clear`, `push`, `splice` on anything returned by the API), the snapshot is unchanged. This runs in the production build configuration as well. *Validates: Requirements 2, 9.2*

**Property 11: Determinism.** For any workbook, two analyses produce identical findings arrays (deep equality, including order and IDs). *Validates: Requirement 8.5*

**Property 12: Fix removes its finding.** For any Range Ghost or Imposter finding with a suggested fix, re-running that detector on the preview model reports no finding at the anchor cell. *Validates: Requirement 9.3*

**Property 13: No network (unit level).** For any analysis run in the test environment, spies on `fetch`, `XMLHttpRequest`, `WebSocket` and `navigator.sendBeacon` record zero calls. The browser-level guarantee is the Playwright test in Requirement 2.5. *Validates: Requirement 2.1*

**Property 14: Unsupported propagates only on evaluated paths.** For any evaluated dependency chain that reaches an unsupported node, downstream results are `Unsupported` and never numbers. An unsupported node in an untaken lazy `IF` branch does not propagate; fixed regressions include `IF(TRUE,1,UNKNOWN())=1` and `IF(FALSE,UNKNOWN(),2)=2`. *Validates: Requirement 14.2, 14.3*

**Property 15: Guards reject before parsing; formula limits do not.** For any ZIP with an entry count, central-directory size or declared/actual decompressed-byte count above its limit (or that is ZIP64), with a CRC mismatch, malformed/truncated stream, local-header disagreement, malformed data descriptor (with or without signature), overlapping occupied ranges involving any entry including directories, a directory entry with non-zero payload or a data-descriptor flag, duplicate normalized name or traversal path, import fails with `LimitExceeded { stage: 'A' }` or a typed invalid-archive error and SheetJS is never called. For any workbook within the file limits that contains a formula longer than 8,192 characters or nested deeper than 64, the import succeeds and only that cell is `Unsupported`. *Validates: Requirement 1.3, 1.5, 1.6*

**Property 16: Worker lifecycle is safe.** For any interleaving of requests, cancellations, worker recreations, start-up errors, post-ready crashes, timeouts and responses (simulated with a fake worker constructor injected into `WorkerClient`): (a) the UI state only reflects responses whose `requestId` equals the latest request; (b) no request is sent to a worker before a `ready` carrying that worker's own `workerId`; (c) a `ready` with any other `workerId` is ignored; (d) every start-up failure ends in `ready` (after the retry) or in `failed`, never in an indefinite wait; (e) a browser `Worker error` or `messageerror` event that fires after `ready` (in the `busy` state) terminates the worker, discards the active request, and follows the same recovery path: one restart attempt with the same 10-second timeout — success → `ready` with visible error reason and user Retry; failure → `failed`; (f) the 10-second timeout applies to both initial `starting` and `restarting` states; (g) a protocol-level `{ kind: 'error' }` message (not a browser event) transitions `busy` → `ready` without triggering a restart. *Validates: Requirements 13.3–13.7*

**Property 17: IF, IFERROR and ROUND semantics.** For any condition and branches, `IF` returns the chosen branch's value and is unaffected by an `Unsupported` or error value in the untaken branch. For any `v`, `IFERROR(v, alt)` equals `alt` iff `v` is an Excel error, and equals `Unsupported` when `v` is `Unsupported`. For `ROUND`:

The property is defined in terms of the **independent oracle** (see below). Every sub-property is a universally quantified claim over inputs in the stated domain; the fast-check generator supplies them.

- **Core domain** (BigInt oracle, closed-form): for any finite `x` with `|x| < 1e15` and integer `n` in `[-15, 15]`, `ROUND(x, n)` equals the oracle output. The oracle is applied to the 15-sig-digit normalisation of `x`, not to the raw double.
- **Extreme positive n** (tiny x, n > 15): for any finite `x` with `|x| < 1e15` and any integer `n > 15`, the result is a normal finite Number with the input sign preserved, signed zero when the decimal rounding coefficient is exactly zero (e.g. `shift ≤ -16`), or positive zero when a non-zero decimal result converts to binary64 zero or a subnormal value; it is never `NaN` or `Infinity`. Specifically: `ROUND(1E-20,16)=0` (shift=−18, Case B); `ROUND(1.2345678901234567E-300,309)=1.23456789E-300` (shift=−5, Case D — the oracle verifies this; the floating-point algorithm cannot).
- **Extreme negative n** (large x, n < -15): for any finite `x` and any integer `n < -15` where `|x| ≥ 1e15` does not apply (i.e. guard Step 2 is not taken): the result is either a finite Number (when the rounded value fits in IEEE 754), `#NUM!` (when it overflows), or `0` (when x is negligible relative to `10^|n|`). Specifically: `ROUND(1E+300,-16)=1E+300` (shift=270, Case A); `ROUND(1.7E+308,-308)=#NUM!` (k=2 overflows; must be `#NUM!`, never `x`).
- **Large-integer guard**: for any finite `x` with `|x| ≥ 1e15` and `n ≥ 0`, result equals `x` unchanged. This is the only case where returning `x` is correct.
- **Signed-zero invariant**: `ROUND(-0,n)` returns `-0`; `ROUND(+0,n)` returns `+0`. A negative non-zero input that rounds mathematically to zero returns `-0`; a positive input returns `+0`. Non-zero subnormal inputs and non-zero decimal ROUND results that convert to binary64 subnormals are canonicalized to positive zero at the worksheet boundary, regardless of input sign.
- **Safety invariant** (all finite `x`, all integer `n`): result is always a finite Number, `0`, `-0`, or `#NUM!`. Never `NaN`, never `Infinity`, never `x` returned as a fallback for overflow.
- **`#NUM!` propagation**: `#NUM!` from ROUND is an Excel error and propagates through dependent cells exactly like `#DIV/0!` or `#VALUE!`.
- **Excel worksheet underflow**: non-zero inputs or computed results with `0 < abs(x) < 2.22507385850721E-308` are canonicalized to positive zero before evaluation or dependency use. Exact IEEE `-0` is preserved and is not a subnormal. JavaScript subnormal values such as `5E-324` and `1E-320` enter the worksheet model as positive zero. Regression: `ROUND(2.22507385850721E-308,308)=0`; the non-zero decimal result `2E-308` is binary64 subnormal and must flush to positive zero.
- **15-significant-digit tie normalization**: exact binary64 inputs whose 15-digit normalization is exactly halfway between two decimal coefficients use the ECMAScript `toPrecision` tie rule (choose the larger coefficient for the positive magnitude). Required regressions: `ROUND(1234567890123445,-1)=1234567890123450` and `ROUND(1000000000000005,-1)=1000000000000010`.
- All required test cases in `tech.md` pass, including all counterexample and tie-normalization cases.

**Independent oracle for Property 17 and task 13.3.**

The oracle is independent of the production normalization and rounding implementation. It decodes the input binary64 bits into an exact rational `num/den` using `BigInt`; it does not call `toPrecision`, `toExponential`, or reuse the production coefficient extraction. It then rounds that rational to 15 significant decimal digits with integer quotient/remainder arithmetic. The tie rule is the ECMAScript `toPrecision` rule: if the exact rational is halfway between two candidate coefficients, choose the larger coefficient for the positive magnitude. This is **not** round-half-to-even.

The oracle and production necessarily share only the final ECMAScript decimal-string-to-Number conversion primitive, because both must produce the same binary64 result. All normalization, exponent discovery, and decimal rounding before that final conversion are independently derived.

```ts
function decodeBinary64(absX: number): { num: bigint; den: bigint } {
  // Excel worksheet subnormals are flushed to positive zero before oracle decoding.
  if (absX !== 0 && absX < 2.22507385850721e-308) return { num: 0n, den: 1n };
  // Read the exact IEEE 754 binary64 representation, big-endian.
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, absX, false);
  const hi = BigInt(view.getUint32(0, false));
  const lo = BigInt(view.getUint32(4, false));
  const bits = (hi << 32n) | lo;
  const expBits = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & 0x000fffffffffffffn;
  const mantissa = expBits === 0 ? fraction : (1n << 52n) | fraction;
  const exp2 = expBits === 0 ? -1074n : BigInt(expBits - 1023 - 52);
  return exp2 >= 0n
    ? { num: mantissa * (2n ** exp2), den: 1n }
    : { num: mantissa, den: 2n ** (-exp2) };
}

function normalizeTo15SigDigits(num: bigint, den: bigint) {
  // 400 decimal places suffice for every non-zero finite binary64:
  // MIN_VALUE > 10^-324 and MAX_VALUE < 2*10^308.
  const P = 400n;
  const scaledFloor = (num * (10n ** P)) / den;
  const floorLog10 = scaledFloor.toString().length - Number(P) - 1;
  const shift = 14 - floorLog10;
  const numerator = shift >= 0 ? num * (10n ** BigInt(shift)) : num;
  const denominator = shift >= 0 ? den : den * (10n ** BigInt(-shift));
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;

  // ECMAScript toPrecision: nearest; exact ties choose the larger coefficient.
  let coefficient = (2n * remainder >= denominator) ? quotient + 1n : quotient;
  let decimalExponent = floorLog10 - 14;
  if (coefficient === 10n ** 15n) {
    coefficient /= 10n;
    decimalExponent += 1;
  }
  return { coefficient, decimalExponent };
}

function oracleRound(x: number, nInput: number): number | '#VALUE!' | '#NUM!' {
  if (!Number.isFinite(x) || !Number.isFinite(nInput)) return '#VALUE!';
  if (x === 0) return x; // Preserve +0 versus -0.
  const n = Math.trunc(nInput);
  if (Math.abs(x) >= 1e15 && n >= 0) return x;
  const sign = (x < 0 || Object.is(x, -0)) ? -1 : 1;
  const { num, den } = decodeBinary64(Math.abs(x));
  const { coefficient, decimalExponent } = normalizeTo15SigDigits(num, den);
  const shift = decimalExponent + n;

  if (shift >= 0) {
    const digits = coefficient.toString();
    const sig = digits[0] + '.' + digits.slice(1);
    const exp = decimalExponent + 14;
    const value = Number(sig + 'e' + exp.toString());
    return Number.isFinite(value) ? sign * value : '#NUM!';
  }
  if (shift <= -16) return sign < 0 ? -0 : 0;

  let k: bigint;
  if (shift === -15) {
    k = coefficient / (10n ** 14n) >= 5n ? 1n : 0n;
  } else {
    const p = BigInt(-shift);
    const intPart = coefficient / (10n ** p);
    const firstDropped = (coefficient / (10n ** (p - 1n))) % 10n;
    k = firstDropped >= 5n ? intPart + 1n : intPart;
  }
  if (k === 0n) return sign < 0 ? -0 : 0;

  const digits = k.toString();
  const sig = digits.length === 1 ? digits : digits[0] + '.' + digits.slice(1);
  const exp = (digits.length - 1) - n;
  const value = Number(sig + 'e' + exp.toString());
  if (!Number.isFinite(value)) return '#NUM!';
  const result = sign * value;
  return result;
}
```

**Oracle independence and limits.** `decodeBinary64` is an exact bit-level rational decode. `normalizeTo15SigDigits` uses rational quotient/remainder and BigInt, not the production `toPrecision(15)` / `toExponential(14)` path. The oracle independently computes the expected 15-digit coefficient and ROUND split. Only the final `Number(decimalString)` conversion is shared, because that is the specified ECMAScript conversion to the required binary64 output. The 400-digit scaling constant is proven sufficient for the complete finite binary64 exponent range; it is not an arbitrary bound on user input or BigInt allocation.

**Tie-rule regressions.** The oracle MUST agree with the actual ECMAScript `toPrecision(15)` behavior on exact halfway inputs. In particular, the prior round-half-to-even oracle was incorrect for this contract: `1234567890123445` normalizes to `1.23456789012345e+15`, not `1.23456789012344e+15`. Required full-function cases are `ROUND(1234567890123445,-1)=1234567890123450` and `ROUND(1000000000000005,-1)=1000000000000010`.

**Conversion error bound.** The final `Number(decimalString)` conversion is correctly rounded to the nearest binary64 value (ties to even), so its error is at most **0.5 ULP** relative to the exact decimal rational passed to it. The 15-significant-digit normalization is a separate intentional policy step and must not be folded into that final-conversion error claim.

**Property-based generation strategy.** The fast-check generator for Property 17 covers:
- Random finite doubles in the Excel worksheet numeric domain, plus explicit just-below/at/just-above boundary cases around `2.22507385850721E-308`. JavaScript subnormal inputs are separately generated to assert worksheet canonicalization to zero.
- Integer n in `[-400, 400]` (covers all possible shift values for any finite double).
- Focused generation around decimal exponent boundaries: n in `{-340 to -300, -20 to -15, -1 to 1, 299 to 340}` to exercise Cases A/B/C/D after worksheet-value canonicalization.
- Both positive and negative x; generate exact `+0` and `-0` separately and assert `Object.is` preservation through import, evaluator and ROUND.
- Negative normal inputs that round to zero (e.g. `ROUND(-0.1,0)`) and positive counterparts; assert signed-zero output separately from non-zero subnormal-input canonicalization.
- JavaScript subnormal values (fc.double near `Number.MIN_VALUE = 5E-324`) as explicit inputs that MUST canonicalize to positive zero at the worksheet-value boundary.
- Values near `MAX_VALUE` with negative n (to trigger the `#NUM!` path).
- Values near `1E-320` with n in `[319, 335]` to assert worksheet canonicalization to zero rather than IEEE subnormal preservation.
- Exact binary64 integer halfway cases around 15-significant-digit normalization boundaries, including `1234567890123445` and `1000000000000005`, to distinguish ECMAScript's larger-coefficient tie rule from ties-to-even.

*Validates: Requirement 14.6*

## Error Handling

| Situation | Behavior |
|---|---|
| Unparseable file, or any resource limit exceeded | Plain message naming the limit, no partial findings |
| Unsupported function | Cell marked unsupported; impact and searches skipped with explanation |
| Circular reference | Marked as cycle; excluded from evaluation; shown in diagnostics |
| Worker crash, or cancellation | Worker terminated and recreated; stale results dropped; user can retry |
| CSV parse problems | Show row number and reason; no comparison result |

## Testing Strategy

- **Unit tests:** A1/R1C1, parser, evaluator functions, each detector on hand-built small models.
- **Property tests:** Properties 1–17 and 6b (`*.prop.test.ts`, fast-check, fixed seeds in CI and logged seeds locally). Written alongside each module, not at the end.
- **Replica tests:** both replicas produce the expected findings (Requirement 11.4).
- **Browser tests (Playwright, against `vite preview`):** network silence from "ready" through every flow, including cancel during a long analysis and re-analysis in the recreated worker (Requirement 2.5); CSP present in the built `index.html`; both replica flows end to end.
- **Benchmark** (`bench/`): seeded generator, default 200 workbooks (50 clean, 150 with one to three planted bugs). It covers **every detector that ships**; Broken Rule cases (planted logic errors with a known violating input) are added only if Broken Rule ships. Ground truth = list of `(detector, sheet, cell)`. A finding is a true positive if detector and anchor cell match. Output: per-detector TP/FP/FN, precision, recall, seed and generator version, written to `docs/benchmark-results.md`.
- **Honesty rules:** README numbers are copied from the benchmark output and always labeled "synthetic planted-bug benchmark". Detectors without benchmark results are not shipped, or are labeled "experimental, not measured". A detector is "done" only when its unit tests, property tests, benchmark run and replica test pass.

## Kiro usage plan (for the Devpost write-up)

- **Specs:** this requirements/design/tasks set drives the build, with traceability from tasks to requirements.
- **Correctness (PBT):** Properties 1–17 and 6b are derived from the EARS requirements and run as property-based tests.
- **Steering:** product principles, tech rules and structure keep generated code consistent (local-only, no eval, pure detectors, licensing).
- **Agent hooks** (create in the Kiro UI):
  1. On save of `src/detectors/**` or `src/core/**` → run the related unit and property tests.
  2. On save of `bench/**` or `src/detectors/**` → re-run `npm run bench` and refresh `docs/benchmark-results.md`.
  3. On save of `src/**` or `index.html` → check that no network APIs or remote URLs were introduced (grep for `fetch(`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `http://`, `https://` in runtime code) and that the CSP still contains `connect-src 'none'`.
  4. On save of `package.json` or `package-lock.json` → remind the developer to update `docs/dependencies.md` and to verify the license of any new dependency.
- Record each meaningful Kiro moment in `docs/kiro-usage.md` as it happens (what was asked, what Kiro produced, what we changed).
