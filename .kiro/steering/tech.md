---
inclusion: always
---

# Tech stack and engineering rules

**Revision:** r2.7 (2026-11-30), see `docs/spec-changelog.md`

## Stack
- **Build:** Vite **8.4.0** (pin the exact patch version at project setup; record it in `docs/dependencies.md`; inspect the generated runtime for `?worker&inline` on that exact version before relying on the CSP). React + TypeScript (`strict: true`).
- **Spreadsheet parsing:** SheetJS Community Edition, installed from the official SheetJS CDN tarball (`https://cdn.sheetjs.com/`). The copy on the public npm registry is outdated; do not use it. **Pin the exact version** chosen at setup in `package.json` and commit `package-lock.json` so the tarball's integrity hash is recorded.
- **XLSX ZIP validation candidate:** `@zip.js/zip.js` **2.25.1** (BSD-3-Clause; no production `dependencies` declared in its `package.json`, as reviewed at tag `v2.25.1`). This is the selected implementation candidate, not yet security-approved. Import `ZipReader` and related primitives from the explicit native core entry point `@zip.js/zip.js/lib/zip-core-native.js`, not the package root: the root entry point selects the ZIP filesystem/WASM build, while the native core avoids that unnecessary WASM/ZipFS path. Configure `useWebWorkers: false` because EXORCELL already owns the analysis worker and must not introduce nested library workers. Apply options at their documented API levels (do not treat them as one undifferentiated constructor object): construct `ZipReader` with `useWebWorkers: false`; call `getEntries()` with `strictness: 'strict'`, `filenameValidation: 'strict'`, `checkAmbiguity: true`, and a deterministic `normalizeFilename` callback (Unicode NFC, then the Unicode Default Case Folding mapping from a pinned Unicode version, then NFC again (NFC → Default Case Folding → NFC); use the default non-Turkic mapping; do not substitute locale-sensitive `toLocaleLowerCase()` or assume JavaScript `toLowerCase()` is full case folding). `checkAmbiguity: true` is required for duplicate detection after normalization; the callback alone only returns normalized names. For each regular file entry, call `getData()` with `useWebWorkers: false`, `strictness: 'strict'`, `checkCrc32: true`, and `checkOverlappingEntry: true`, writing to the custom bounded `WritableStream`. The strict entry-data check compares local-header filename, flags, compression method, CRC and sizes; overlap checking must be enabled while processing regular file entries sequentially. Independently parse and validate the local header and occupied byte range for every central-directory entry (including directory entries): verify header signature, flags, compression method, filename, CRC/sizes when no data descriptor is set; safely locate and validate a data descriptor when the flag is set; compute each complete occupied range from local-header start through data descriptor; reject out-of-bounds or overlapping ranges across all entries. Directory entries must have zero compressed and uncompressed sizes and must not use a data descriptor; reject otherwise. This independent all-entry range pass is mandatory because the public TypeScript `DirectoryEntry` type does not expose `getData()`. For every regular file entry, additionally call `getData()` sequentially with `checkOverlappingEntry: true` as defense in depth, and stream it to a custom bounded `WritableStream` that counts actual bytes and aborts on per-entry or aggregate budget exceedance. Never use `Uint8ArrayWriter`, `BlobWriter`, or concurrent extraction for untrusted workbook entries. Independently preflight EOCD/central-directory structure and reject ZIP64 before invoking SheetJS; zip.js supports ZIP64 and therefore does not enforce EXORCELL's rejection policy by itself. Reconcile declared sizes, actual output sizes, local headers and data descriptors. Do not pass the workbook to SheetJS until all checks pass. Acceptance remains blocked on adversarial tests and memory-bound evidence.
- **Property-based testing:** `fast-check` as a development-only test dependency. It is used by property tests and is never imported by application code or bundled into the production build.
- **Unit and property tests:** Vitest.
- **Browser tests:** Playwright (network-silence, cancellation and replica end-to-end tests).
- **Concurrency:** analysis runs in a Web Worker that is **inlined into the main bundle** (Vite `?worker&inline`), so creating a worker never fetches a script.
- **Hosting:** static files only. No backend, database or serverless functions.

## Engineering rules
1. **No network after the app is ready.** No HTTP clients, analytics, remote fonts or remote assets. The production build ships this Content Security Policy as a meta tag:
   `default-src 'self'; connect-src 'none'; script-src 'self'; worker-src blob:; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'`
   - `worker-src blob:` is needed because the inlined worker is started from a Blob URL that our own bundle creates. Each call to the Vite inline worker constructor builds a **new** Blob URL from the code embedded in the bundle (and Vite revokes it after the worker loads). We never cache or reuse a Blob URL. Creating a worker therefore needs no network request. No other code creates Blob workers.
   - The worker bundle must be self-contained: no dynamic `import()` and no `importScripts` inside the worker.
   - **Ready** means: all page scripts are loaded AND the worker has posted `{ kind: 'ready' }` after initializing. After ready, zero requests are allowed, including when a worker is terminated and recreated.
   - The CSP is injected only into the production build (the Vite dev server needs a WebSocket for hot reload). Network tests run against `vite preview`.
   - Because `connect-src 'none'` forbids `fetch`, demo replicas are **generated in the browser by code**, never fetched.
2. **No `eval`, no `new Function`.** The formula evaluator is a hand-written parser and interpreter.
3. **Pure detectors.** Each detector is `(model: WorkbookModel, options) => Finding[]`, with no DOM, I/O or global state.
4. **Determinism.** Same input gives the same findings, order and IDs. All randomness (fast-check, benchmark generator) uses an explicit, recorded seed.
5. **Real immutability, in every build.** The model never exposes a `Map`, `Set` or array that callers could mutate. Sheets are class instances that keep cells in a private field (`#cells`) and expose only read methods (`getCell`, `cellsInRow`, `cellsInColumn`, `entries()` returning copies or frozen objects). Cell objects are frozen with `Object.freeze` in all builds (cells are plain objects, so freezing them is effective). Fix previews use a copy-on-write `Overlay`. A test asserts that every mutation attempt fails or has no effect on the original.
6. **Explicit unsupported paths and lazy branches.** Unsupported functions and constructs are represented as typed `Unsupported` AST nodes. Do not mark the entire host formula unsupported merely because an unsupported node exists somewhere in its syntax tree. Lazy `IF` evaluates only its selected branch, so an unsupported node in the untaken branch does not propagate. Unsupported nodes reached on the selected evaluation path propagate to dependents. Formula length/depth limit violations still mark the host cell unsupported at import. The app never shows a number it could not actually compute.
7. **Resource guards, in stages** (see the limits tables below).
8. **Worker lifecycle.** `WorkerClient` receives the worker constructor/factory as a constructor parameter (not a hard-coded import), so the production app supplies the Vite inline worker constructor and tests supply a fake. Cancelling calls `worker.terminate()` and calls the constructor again (no network). Each worker instance gets a `workerId` generated on the main thread and sent in an `init` message; the worker answers `ready` with the same `workerId`, and a `ready` from any other id is ignored. No request is sent before the current worker is ready. The **10-second ready timeout** applies to both initial startup (`starting` state) and restart after cancel or crash (`restarting` state). If the worker raises `error` or `messageerror` **at any time** (before or after `ready`) — or if `ready` does not arrive within 10 seconds — the client: (a) marks the active `workerId` and `requestId` as stale and discards any further messages from them; (b) terminates the failed worker; (c) attempts one automatic restart; (d) if the restart succeeds (new `ready` arrives within 10 seconds), returns to `ready`, surfaces the error reason as a visible inline message, and offers a user-controlled Retry action to re-submit the last request — it does **not** replay the analysis automatically; (e) if the restart also fails, enters the visible `failed` state with the reason and a Retry button. A protocol-level `{ kind: 'error'; requestId }` message in the worker protocol is distinct from a browser `Worker error` event: the former is a typed result for a specific request and transitions the client from `busy` back to `ready`; the latter is a worker-process crash and triggers the recovery sequence above. Every request carries a `requestId`; any message whose `requestId` is not the current one is discarded.
9. **Licensing.** The project is MIT-licensed. Add only dependencies with permissive OSI licenses (MIT, Apache-2.0, BSD, ISC). Check the license before adding anything and record it in `docs/dependencies.md`. No copyleft formula engines.
10. **Small modules.** Prefer files under ~300 lines and functions under ~50 lines.

## Resource limits

### File limits: exceeding any of these stops the import (plain message naming the limit, no partial findings)

| Stage | Limit | Value |
|---|---|---|
| Before parsing | File size (compressed) | 25 MB |
| Before parsing, XLSX only (EOCD/central-directory preflight plus bounded streaming validation) | Number of ZIP entries | 10,000 |
| | Central directory size | 10 MB |
| | Declared uncompressed size per entry | 200 MB |
| | Total declared uncompressed size of all entries | 200 MB |
| | Actual decompressed bytes per entry | 200 MB |
| | Total actual decompressed bytes across all entries | 200 MB |
| | Worksheet parts (`xl/worksheets/*.xml`) | 50 |
| Before parsing, XLSX worksheet XML preflight | XML part size (worksheets, sharedStrings, styles) | 8 MiB each |
| | Aggregate size of those XML parts | 32 MiB |
| | Total worksheet cell elements | 100,000 |
| | Worksheet row index | 100,000 |
| | Worksheet columns | 16,384 |
| | Dense-array address footprint across worksheets | 1,000,000 slots |
| | ZIP64 archives, malformed/truncated deflate, CRC mismatch, declared/actual size mismatch, local-header disagreement, overlapping entry data, duplicate normalized names, or path traversal | rejected |
| Before parsing, CSV | File size | 50 MB |
| After parsing (SheetJS already ran; the model is discarded) | Sheets | 50 |
| | Non-empty cells | 2,000,000 |
| During CSV parsing | Rows | 250,000 |
| | Columns per row | 256 |
| | Non-empty or empty field cells | 2,000,000 |
| | Maximum field length | 1 MiB |

### Formula limits: exceeding these marks only that cell `Unsupported` (import continues)

| Limit | Value |
|---|---|
| Formula length | 8,192 characters (Excel's own maximum) |
| Parser nesting depth | 64 |

## Evaluator semantics (supported subset)
- **Literals:** numbers, strings, booleans. **References:** `A1`, `$A$1`, mixed, ranges, same-workbook sheet references `Sheet2!A1`.
- **Operators:** `+ - * / ^ &`, unary `-`, `%`, comparisons `= <> < > <= >=`.
- **Functions:** `SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT`, `COUNTA`, `IF`, `IFERROR`, `ROUND`, `ABS`, `AND`, `OR`, `NOT`.
- **Blank cells:** 0 in arithmetic, "" in `&`. Ignored by `SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT` and `COUNTA` when inside a range.
- **Text:** in arithmetic, numeric text (e.g. `"3"`) is converted to a number; any other text gives `#VALUE!`. Text inside a range is ignored by `SUM`, `AVERAGE`, `MIN`, `MAX` and `COUNT`, and counted by `COUNTA`.
- **Booleans:** `TRUE` = 1 and `FALSE` = 0 in direct arithmetic. Ignored inside ranges by `SUM`, `AVERAGE`, `MIN`, `MAX` and `COUNT`.
- **Comparisons:** numbers < text < booleans when types differ; text comparison is case-insensitive; blank compares as 0 against numbers and as "" against text.
- **Errors:** errors in operands propagate (leftmost first). `AVERAGE` with no numeric values gives `#DIV/0!`.
- **IF(cond, a, b):** evaluates `cond` first; an error or `Unsupported` in `cond` is returned as is. Otherwise only the chosen branch is evaluated (lazy), so an unsupported or erroring cell in the other branch does not affect the result. A missing `b` gives `FALSE`. A non-zero number is TRUE; text in `cond` gives `#VALUE!`.
- **IFERROR(v, alt):** returns `alt` only when `v` is an Excel error (`#DIV/0!`, `#VALUE!`, `#REF!`, `#NAME?`, `#N/A`, `#NUM!`). `Unsupported` is **not** an Excel error and is returned as `Unsupported`, because we cannot know whether Excel would have produced an error.
- **ROUND(x, n):** rounds half away from zero, like Excel (`ROUND(2.5,0)=3`, `ROUND(-2.5,0)=-3`). Negative `n` rounds to tens, hundreds, etc.; non-integer `n` is truncated toward zero; non-numeric `n` gives `#VALUE!`.

  **Excel worksheet numeric domain.** JavaScript's IEEE-754 domain is wider than Excel worksheet values. Excel worksheets do not support subnormal numbers; worksheet values below the minimum positive normal magnitude (`2.22507385850721E-308`) are converted to positive zero. EXORCELL SHALL canonicalize non-zero imported and computed worksheet numbers with `0 < abs(x) < 2.22507385850721E-308` to positive `0` before detector or dependency use; exact IEEE negative zero (`-0`) is preserved. ROUND outputs below this threshold are also canonicalized to `0`. `NaN` and `Infinity` are invalid inputs and give `#VALUE!`; a mathematically rounded result outside the maximum finite range gives `#NUM!`. This is an Excel worksheet compatibility rule, not generic IEEE-754 subnormal preservation. Preserve the IEEE negative-zero sign where present; do not conflate `-0` with subnormal underflow.

  **Why floating-point scaling is not used.** A naive `x * 10^n` approach overflows to `Infinity` whenever `n ≥ 309` (because `10^309 > Number.MAX_VALUE`), even when the input `x` is tiny and the rounded result is perfectly representable — for example, `ROUND(1.2345678901234567E-300, 309)` has a valid result of `1.23456789E-300` but `x * 10^309 = Infinity`. Similarly, returning `x` unchanged when the final result overflows is incorrect — for example, `ROUND(1.7E+308, -308)` rounds mathematically to `2E+308`, which exceeds `Number.MAX_VALUE`; returning the original `1.7E+308` instead of `#NUM!` is wrong. The algorithm below avoids both problems by operating entirely on the decimal coefficient using BigInt.

  **Algorithm (BigInt decimal coefficient approach):**

  *Step 1 — Early exits.*
  - `x = 0` → return `x` unchanged, preserving exact `-0`.
  - Truncate `n` toward zero to integer `n`.

  *Step 2 — Large-integer guard.*
  - If `|x| ≥ 1e15` and `n ≥ 0`: return `x` unchanged. (Excel's 15-significant-digit display means these values have no meaningful sub-integer digits; ROUND(..., n ≥ 0) is a no-op.)

  *Step 3 — 15-significant-digit normalisation.*
  - Let `d = Number(Math.abs(x).toPrecision(15))`. All subsequent arithmetic is on `d`, not on `x`. Work with the sign separately: let `sign = (x < 0 || Object.is(x, -0)) ? -1 : 1`.
  - The 15-significant-digit conversion follows the current ECMAScript `Number.prototype.toPrecision` rule: choose the closest decimal coefficient; if two are equally close, choose the larger coefficient for the positive magnitude. The independent oracle MUST reproduce this rule from the exact binary64 rational, without calling `toPrecision` or `toExponential`.

  *Step 4 — Extract decimal coefficient `M` and exponent `E`.*
  - Compute `expStr = d.toExponential(14)`. This always produces the form `"d.dddddddddddddde±exp"` (1 digit before the dot, 14 after, then `e` and the base-10 exponent).
  - Let `expNum = parseInt(expStr.slice(expStr.indexOf('e') + 1), 10)`.
  - Let `M_str = expStr[0] + expStr.slice(2, expStr.indexOf('e'))` — this removes the decimal point to give a 15-digit decimal string.
  - Let `bigM = BigInt(M_str)`. Then `10n**14n ≤ bigM ≤ 10n**15n - 1n` (exactly 15 decimal digits).
  - Let `E = expNum - 14`. Then `d = Number(bigM) * 10^E` (with 15-sig-digit precision).

  *Step 5 — Compute shift.*
  - `shift = E + n`.

  *Step 6 — Rounding by case.*

  **Case A — `shift ≥ 0`:** `d × 10^n` is already an integer (all 15 significant digits are left of the rounding position). The rounded value equals `d`. Return `sign * d`.

  **Case B — `shift ≤ -16`:** `|d × 10^n| = bigM × 10^shift < 10^15 × 10^-16 = 0.1`. The value is strictly less than 0.5, so it rounds to zero. Return signed zero: `sign < 0 ? -0 : 0`.

  **Case C — `shift = -15`:** `bigM × 10^-15 ∈ [0.1, 1.0)`. The rounding decision depends only on the most-significant digit of `bigM`: let `leadDigit = bigM / 10n**14n`. If `leadDigit ≥ 5n`, then `k = 1n`; else `k = 0n`. Proceed to Step 7.

  **Case D — `shift ∈ [-14, -1]` (i.e. `p = -shift ∈ [1, 14]`):** Let `p = BigInt(-shift)`. Split `bigM` at the `p`-th digit from the right:
  - `intPart = bigM / (10n ** p)` (BigInt truncating division).
  - `firstDropDigit = (bigM / (10n ** (p - 1n))) % 10n`.
  - If `firstDropDigit ≥ 5n`: `k = intPart + 1n`, else `k = intPart`.
  Proceed to Step 7.

  *Step 7 — Convert `k` to a Number using an exact decimal string (no floating-point power of ten).*
  - If `k = 0n`: return signed zero: `sign < 0 ? -0 : 0`.
  - Let `ks = k.toString()` (the decimal string of `k`; always ≥ 1 digit, no leading zeros, since `k ≥ 1`).
  - Let `dk = ks.length`.
  - Let `exp10 = (dk − 1) − n` (the base-10 exponent when `k` is written in normalised scientific notation, i.e. one digit before the decimal point).
  - Let `sig = (dk === 1) ? ks : ks[0] + '.' + ks.slice(1)`.
  - Let `numStr = sig + 'e' + exp10.toString()`. This is an exact decimal scientific-notation string for `k × 10^(−n)`. No floating-point intermediate is computed; in particular, `Math.pow(10, −n)` is never called, which prevents intermediate underflow to zero when `n` is large and positive (e.g. `n = 330`).
  - Let `result_abs = Number(numStr)`. Per ECMAScript §7.1.4.1 this is the nearest representable IEEE 754 double to the exact decimal value of `numStr`. The conversion is correctly rounded (nearest, ties to even).
  - If `result_abs` is not finite: return `#NUM!` (the rounded value exceeds `Number.MAX_VALUE`). Do **not** return `x` or any substitute value.
  - If `result_abs = 0`: return positive `0`. This is binary64 conversion underflow; it differs from exact signed zero produced when `k` is zero.
  - If `0 < result_abs < 2.22507385850721E-308`: return positive `0`. The decimal result converted to a non-zero binary64 subnormal; Excel worksheet-boundary canonicalization flushes it to positive zero, regardless of the input sign.
  - Otherwise return `sign × result_abs`. Only normal finite non-zero results retain the input sign.

  **BigInt size bound.** `bigM` has at most 15 decimal digits. `10n**p` for `p ≤ 15` has at most 16 digits. `k` has at most 16 decimal digits (`intPart + 1` when all digits round up). All BigInt operands are ≤ 16 decimal digits; every operation is O(1) in practice. `ks` is therefore at most 16 characters; `numStr` is at most ~20 characters; no large allocations occur.

  **Known limitation.** Results are normalised to 15 significant digits (via `toPrecision(15)`) before rounding. Inputs with more than 15 significant digits may therefore differ from Excel in the last digit. This is an intentional design choice for Excel compatibility and is the only source of imprecision beyond the final IEEE 754 conversion, which is correctly rounded to 0.5 ULP.

  **Required test cases (all verified against the independent oracle defined in design.md; failures are implementation defects):**

  *Standard cases:*
  `ROUND(2.675,2)=2.68`, `ROUND(1.005,2)=1.01`, `ROUND(-0.125,2)=-0.13`, `ROUND(0.285,2)=0.29`, `ROUND(1234.5,-2)=1200`, `ROUND(-1234.5,-1)=-1230`, `ROUND(999.5,0)=1000`, `ROUND(5E-10,9)=1E-9`, `ROUND(2.5,1.9)=2.5`, `ROUND(-2.5,-0.9)=-3`, `ROUND(123,-20)=0`.

  *Large-integer guard (Step 2):*
  `ROUND(1E+300,5)=1E+300` unchanged, `ROUND(1.7976931348623157E+308,2)` unchanged, `ROUND(1E+308,16)` unchanged.

  *Extreme positive n / tiny x (Case B — shift ≤ −16):*
  `ROUND(5E-324,2)=0` *(shift=−338+2=−336)*, `ROUND(1E-20,16)=0` *(shift=−34+16=−18)*.

  *Extreme negative n / large x (Case A — shift ≥ 0):*
  `ROUND(1E+300,-16)=1E+300` *(shift=270)*, `ROUND(1E-300,-1)=0` *(shift=−315, Case B)*.

  *Half-away-from-zero:*
  `ROUND(2.5,0)=3`, `ROUND(-2.5,0)=-3`.

  *15-significant-digit normalisation tie cases (ECMAScript tie chooses the larger positive coefficient):*
  `ROUND(1234567890123445,-1)=1234567890123450`
  `ROUND(1000000000000005,-1)=1000000000000010`
  These cases distinguish the specified ECMAScript tie rule from a round-half-to-even oracle; both inputs are exactly representable binary64 integers.

  *Counterexample 1 — overflow on floating-point scale-up (resolved in r2.4; string algorithm returns the correct value):*
  `ROUND(1.2345678901234567E-300,309)=1.23456789E-300`
  *(M=123456789012346, E=−314; shift=−5; k=1234567890; ks="1234567890", dk=10, exp10=(10−1)−309=−300; numStr="1.23456789e-300"; Number("1.23456789e-300")=1.23456789E−300.)*

  *Counterexample 2 — final result overflows; must return `#NUM!`, not `x` (resolved in r2.4):*
  `ROUND(1.7E+308,-308)=#NUM!`
  *(k=2; ks="2", dk=1, exp10=(1−1)−(−308)=308; numStr="2e308"; Number("2e308")=Infinity → #NUM!.)*

  *Counterexample 3 — JavaScript subnormal input versus Excel worksheet value:*
  JavaScript can represent `1E-320` and `5E-324` as non-zero IEEE subnormal doubles. Excel worksheet values do not preserve these numbers: the worksheet boundary canonicalizes them to positive zero before formula evaluation. Therefore `ROUND(1E-320,330)=0`, `ROUND(1E-320,324)=0`, `ROUND(5E-324,324)=0`, `ROUND(-1E-320,330)=0`, and `ROUND(2.22507385850721E-308,308)=0` (the non-zero decimal result `2E-308` converts to a subnormal binary64 value and is flushed to positive zero). The JavaScript decimal-string conversion examples above describe the host language only and MUST NOT be used as Excel worksheet expected results.

- **Cached values:** for cells outside the recompute cone, the evaluator uses the value cached in the file. Cells inside the cone are recomputed.
- **Unsupported:** an unknown function, array formula, defined name, external link, cycle, or formula over formula limits yields a typed `Unsupported(reason)` node/value. It propagates only along evaluated dependency paths; lazy `IF` does not evaluate or propagate a node in its untaken branch. It is never converted to 0 or a guess.

## Commands
- `npm run dev`: local dev server
- `npm test`: unit and property tests
- `npm run test:e2e`: Playwright tests against `vite preview` (network silence including cancel and re-analysis, replicas)
- `npm run bench`: run the benchmark and write `docs/benchmark-results.md`
- `npm run build`: production build to `dist/`
- `npm run replicas`: write the demo replica files to `demo-files/` for download and inspection (same generator as the app)
