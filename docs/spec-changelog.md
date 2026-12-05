# Specification changelog

## 2026-12-03 — implementation-time decisions and spec defects found while building (branch `claude/mvp`)

These were found while implementing and testing r2.7. Each is reflected in code and tests; the r2.7 spec files under `.kiro/` are not rewritten, so this entry is the authoritative record of the deviations. Implementation on `claude/mvp` was carried out by Claude (Anthropic) under the owner's autonomous-engineering mandate of 2026-12-02; see `docs/kiro-usage.md` for the attribution split.

| # | Area | Decision / correction | Evidence |
|---|---|---|---|
| D-01 | ROUND (spec defect) | `tech.md` Step 3–4 converts the 15-digit `toPrecision` value back to a Number before extracting M and E. For finite x within about 0.5e293 of `Number.MAX_VALUE` that conversion overflows to `Infinity`. The coefficient and exponent are now read directly from the `toPrecision` string. Results are otherwise identical to the algorithm and to the independent oracle. | `src/core/evaluator/round.ts`; regression cases `ROUND(1.7976931348623157e308, 2)`, `(…, -1)`, `(-…, -2)` in `tests/core/round.test.ts`; Property 17 over all finite doubles. |
| D-02 | Numeric boundaries | Non-finite numbers (NaN, ±Infinity) and invalid dates delivered by SheetJS raise `ParseFailure` (the import stops; nothing is coerced or clamped). `makeCell` throws on a non-finite number (model invariant). A numeric literal beyond binary64 (e.g. `=1E+400`) is `Unsupported` (`parse-error:number-out-of-range`). | `tests/core/numericBoundaries.test.ts` |
| D-03 | Text coercion (interpretation) | The spec does not say what happens to numeric-looking text beyond the binary64 range. `"1e400"` in arithmetic gives `#VALUE!` (treated as non-numeric text, as Excel's VALUE does), not `#NUM!` and not an infinity. Text that underflows (`"1e-400"`) becomes +0 like any subnormal. | `tests/core/numericBoundaries.test.ts` |
| D-04 | Signed zero | A computed product that underflows past the subnormals is an IEEE -0 and is kept as -0 under the existing rule (only non-zero subnormals become +0). It compares equal to 0. Documented by test, no behaviour change. | `tests/core/numericBoundaries.test.ts` |
| D-05 | Imposter Cell | A total/subtotal aggregate whose range lies along the scanned line and overlaps the sequence ends that sequence (same rule as Range Ghost, Requirement 4.6), so a totals row under a formula column is not reported as a pattern break. | `src/detectors/imposterCell.ts`; Property 6/6b tests |
| D-06 | Worker build | The worker is bundled with `?worker&inline` and `worker.format: 'es'` (a module worker created from a `blob:` URL), consistent with `worker-src blob:`. | `vite.config.ts`, `src/main.tsx` |
| D-07 | Worker protocol | Two additions to the design's message list: request `replica` (build an illustrative replica inside the worker and analyze it) and response `comparison` (source-comparison result). | `src/worker/protocol.ts`; Property 16 |
| D-08 | E2E flow (g) | To make the failed state observable, the test makes `URL.createObjectURL` fail twice (first attempt and the automatic retry); a third attempt after the user clicks Retry succeeds. Vite's inline-worker fallback then tries a `data:` worker, which the CSP blocks. Observed and recorded (not hidden): exactly two `worker-src data` violation reports; any other violation fails the test. The CSP was not changed. This resolves the Task 12 tension recorded in KIRO-20261202-01 (Observations 2–4): zero violations are asserted for every other flow, and (g) records the blocked `data:` fallback instead of suppressing it. | `tests/e2e/flows.spec.ts`; local run 2026-12-03 annotation `["worker-src data","worker-src data"]` |
| D-09 | ZIP name normalization | Case folding is pinned to Unicode 15.1.0 (table generated from CPython, `scripts/genCaseFolding.py`). NFC uses the JavaScript engine's `String.prototype.normalize`, so NFC follows the browser's Unicode version and is not pinned. | `src/io/caseFolding.ts`, `src/io/zipNames.ts`; guards tests |
| D-10 | ZIP library behaviour | zip.js 2.25.1 reports entry names after the `normalizeFilename` callback, so Stage A matches zip.js entries to its own independent parse by normalized name. Options used (`strictness: 'strict'`, `filenameValidation: 'strict'`, `checkAmbiguity`, `checkCrc32`, `checkOverlappingEntry`, `useWebWorkers: false`) were checked against the pinned package's `index.d.ts`. | `src/io/guards.ts`; `tests/io/guards.test.ts`, `tests/io/stageAFallthrough.test.ts` |
| D-11 | Benchmark ground truth | Imposter Cell expectations are conditioned on the documented rule after all bugs are planted (2/3 majority shared by ≥ 2 cells; a typed number needs majority-pattern formulas within 2 cells on both sides). Excluded expectations are counted and reported in `docs/benchmark-results.md`, not counted as passes. | `bench/generate.ts` v1.1.0 |
| D-12 | Tooling | Benchmark runs with Node's native TypeScript type stripping (`node bench/run.ts`), which does not support TypeScript parameter properties; those were rewritten as explicit fields (no behaviour change). `@types/node` 24.19.4 was added as a dev dependency for the Node-side configs. | commits `c6012f2`, `408e286`; `docs/dependencies.md` |

## 2026-12-01 — owner approval, scope freeze and four-day execution plan

- The project owner approved r2.7 as the implementation baseline on 2026-12-01. This approval is specification-only; no merge to `main`, deployment, publication, repository-visibility change or Devpost submission is authorized.
- The approved MVP scope is exactly three detectors: Range Ghost, Imposter Cell and Truncation Wraith.
- Removed the former Requirement 7 / Property 9 / Broken Rule feature, including `searchRule`, `rules.ts`, `RuleEditor.tsx`, the related detector/UI/icon, benchmark cases and rule-search E2E flow. Requirement 7 and Property 9 identifiers are reserved rather than reused; later IDs remain unchanged for traceability.
- Removed the former Requirement 9.4 patched-workbook download stretch feature and its design/task references. The non-destructive fix preview remains in scope.
- Removed former implementation task 19 (Broken Rule) and task 22 (patched-copy download). To keep the active task list contiguous, former tasks 20–21 and 23–29 were renumbered to 19–20 and 21–27, respectively.
- Kept `fast-check` as a development-only property-testing dependency; it must not be imported by runtime code or bundled into production.
- Reset the implementation calendar to Dec 1–4, 2026. Added a hard XLSX Stage-A adversarial security-gate checkpoint for Dec 2, 23:59 Riyadh. If it fails, XLSX import remains disabled; no security reduction or unsupported-use claim is permitted.
- Added `docs/kiro-usage.md` as the factual log for every Kiro IDE session and `docs/KIRO-START-TASK-1.md` as the approved task-1-only kickoff prompt.
- The approved baseline is to be preserved on a dedicated snapshot branch, with implementation isolated on a separate branch. No merge to `main` has been made.


## 2026-12-01 review-maintenance follow-up

- Clarified the Worker protocol summary in `.kiro/specs/exorcell-mvp/design.md`: operation messages carry `requestId`; the `init`/`ready` handshake carries `workerId` only.
- Retired the obsolete r2.2 `SPECIFICATION-ONLY REVIEW` prompt from `دليل-الحزمة.md`; retained a concise notice that no implementation prompt is approved yet.
- Added `docs/STATUS-2026-12-01.md` as the current repository, transfer, and approval-gate record. The earlier `docs/STATUS-2026-11-30.md` remains an immutable historical snapshot and is explicitly marked as superseded.


## r2.7 (2026-11-30): independent engineering review corrections

Additional corrections EXR-007/008: preserve exact IEEE negative zero independently from non-zero subnormal values; ensure every ROUND early exit and oracle branch preserves the sign; add explicit signed-zero regressions. EXR-009 clarifies signed-zero versus final binary64 underflow outcomes and removes a non-negative-result wording contradiction. EXR-010 closes a remaining gap: non-zero decimal results that convert to a non-zero binary64 subnormal must also flush to positive worksheet zero, not retain a negative subnormal sign.

Candidate revision on `spec/r2.7-review`; r2.6 remains immutable. This revision corrects Excel worksheet subnormal handling, lazy Unsupported propagation, ZIP actual-decompression preflight, Range Ghost indexing, container identification and CSP test requirements. Specification changes only; no implementation or runtime validation is implied.

| Finding | Correction | Files |
|---|---|---|
| EXR-001 (P0) | Canonicalize Excel worksheet subnormal values below `2.22507385850721E-308` to zero; update ROUND cases and tests. | requirements, design, tech, tasks, sources |
| EXR-002 (P1) | Propagate Unsupported only when evaluation reaches the node; preserve lazy IF. | requirements, design, tech, tasks |
| EXR-003 (P1) | Require bounded streaming ZIP preflight, actual-byte budgets, CRC-32 and structural consistency before SheetJS. | requirements, design, tech, tasks |
| EXR-004 (P1) | Pre-index Range Ghost structures and benchmark dense formula cases. | design, tasks |
| EXR-005 (P1) | Validate CFB/BIFF and XLSX package structure beyond magic bytes. | design, tasks |
| EXR-006 (P2) | Require CSP violation and inline-style browser checks. | design, tasks |
| EXR-007 (P1) | Preserve IEEE negative zero independently from subnormal underflow. | design, tech, tasks, sources |
| EXR-008 (P1) | Exclude exact zero from subnormal flushing; preserve signed zero through ROUND early exits and oracle. | requirements, design, tech, tasks |
| EXR-009 (P1) | Requirements conflated exact decimal rounding-to-zero with non-zero decimal values that underflow during final binary64 conversion; Property 17 described negative outputs as non-negative. | Distinguish signed zero from positive-zero underflow and state sign-preserving finite outputs. | requirements, design |
| EXR-010 (P1) | ROUND's final conversion path flushed only a binary64 conversion that became exactly zero; a non-zero subnormal conversion could still escape with the input sign despite worksheet canonicalization. | Explicitly flush every non-zero subnormal final binary64 result to positive zero; clarify the Property 17 domain and add `ROUND(2.22507385850721E-308,308)=0` regression. | tech, requirements, design, tasks |
| EXR-011 (P1) | ZIP inflater dependency was unresolved and the initial candidate did not have a sufficiently explicit bounded-streaming integration contract. | Select `@zip.js/zip.js@2.25.1` (BSD-3-Clause) as implementation candidate; specify the native-core subpath to avoid WASM/ZipFS, strict mode, sequential all-entry overlap/CRC validation, bounded output streams, ZIP64 preflight rejection and no nested workers. Security approval remains blocked on adversarial tests, memory evidence and production network-silence validation. | tech, design, tasks |
| EXR-012 (P1) | ZIP options were not assigned to their actual API levels; normalized duplicate rejection omitted the required ambiguity check. | Specify `getEntries()` options (`strictness`, `filenameValidation`, `normalizeFilename`, `checkAmbiguity`) separately from per-entry `getData()` options (`strictness`, `checkCrc32`, `checkOverlappingEntry`); explicitly disable library workers. | tech, design, tasks, review report |
| EXR-013 (P2) | “Unicode case folding” was underspecified and could be implemented as locale-sensitive or incomplete JavaScript lowercasing. | Require NFC plus a pinned Unicode Default Case Folding version and fixtures for multi-code-point and sigma-variant collisions. | tech, design, tasks, review report |
| EXR-014 (P1) | The public `DirectoryEntry` type does not expose `getData()`, so relying only on zip.js per-entry overlap checks could omit directory-entry local-header/data ranges. | Require independent local-header/data-descriptor parsing and occupied-range overlap checks for every entry; validate data descriptors with and without signatures; reject directory entries carrying payload or data-descriptor flags; retain zip.js overlap checks for regular files. | tech, design, tasks, review report |
| EXR-015 (P2) | Unicode normalization did not explicitly re-normalize after case folding, leaving canonical-equivalence behavior underspecified. | Pin NFC → Unicode Default Case Folding (default non-Turkic mapping) → NFC and require canonical-equivalence fixtures. | tech, design, tasks, review report |

# Spec changelog

## r2.6 (2026-11-30): independent ROUND oracle and corrected subnormal derivations

Source: audit of the uploaded r2.5 workspace and execution of its three audit scripts under Node.js v22.16.0.

| # | Defect in r2.5 | Change in r2.6 | Files |
|---|---|---|---|
| P0 | Worked examples for `ROUND(1E-320,330)` and `ROUND(1E-320,324)` incorrectly claimed `toPrecision(15)` produced `1.00000000000000e-320`, with incorrect coefficient `M=10^14` and exponent `E=-334`. Actual JavaScript produces `9.99988867182683e-321`; `M=999988867182683`, `E=-335`. | Corrected all affected subnormal derivations and intermediate values. For n=330, `k=9999888672`, `numStr=9.999888672e-321`, final Number is `1E-320`. For n=324, `k=10000`, `numStr=1.0000e-320`, final Number is `1E-320`. | tech.md, design.md, tasks.md |
| P0 | The purported independent oracle used ties-to-even for 15-digit normalization, while ECMAScript `toPrecision` selects the larger coefficient when two candidates are equally close. It therefore disagreed with production on exact halfway inputs such as `1234567890123445`. | Replaced the oracle with exact IEEE 754 bit decoding to a rational plus independent BigInt quotient/remainder normalization. Exact ties increment the positive coefficient, matching the ECMAScript rule. The oracle does not call `toPrecision` or `toExponential`; only the final `Number(decimalString)` conversion is shared. | design.md, requirements.md, tasks.md |
| P1 | The prior oracle-independence statement incorrectly claimed the final conversion step was not shared, and its normalization comparison treated equivalent exponent spellings (`e+0` vs `e0`) as mismatches. | Documented the precise independence boundary and added a numeric/normalized comparison rule rather than raw exponent-string equality. | design.md |
| P1 | No regression tests covered exact ties in 15-significant-digit normalization. | Added `ROUND(1234567890123445,-1)=1234567890123450` and `ROUND(1000000000000005,-1)=1000000000000010` to required tests and property generation. | tech.md, requirements.md, design.md, tasks.md |

Unchanged: r2.5 string-based Step 7; Worker lifecycle and recovery; strict CSP and no-network policy; ZIP central-directory/resource guards; PHE strict-prefix ordering; benchmark integrity; five-day critical-path and optional Broken Rule decisions.

## r2.5 (2026-11-29): sixth-review Step 7 underflow correction (diff only)

Source: independent audit of r2.4 identifying one critical defect in the final Number conversion of the BigInt ROUND algorithm.

| # | Defect in r2.4 | Change in r2.5 | Files |
|---|---|---|---|
| P0 | Step 7 computed `result_abs = Number(k) * Math.pow(10, -n)`. For large positive `n` (e.g. n=330), `Math.pow(10, -330) = 0` in IEEE 754 (10^-330 < MIN_VALUE ≈ 5E-324), causing the product to be 0 even when k is non-zero and the correct result is representable. Counterexample: `ROUND(1E-320, 330)` has k=10^10 and correct result ≈1E-320, but old Step 7 returned 0. The r2.4 "1 ULP" error-bound claim was also invalidated — the error can be arbitrarily large (returning 0 instead of ~1E-320). | Step 7 replaced: construct the exact decimal scientific-notation string `numStr` from `k.toString()` and `n` (formula: `ks = k.toString(); dk = ks.length; exp10 = (dk-1)-n; sig = dk===1 ? ks : ks[0]+'.'+ks.slice(1); numStr = sig+'e'+exp10`), then call `Number(numStr)` for a single correctly-rounded atomic conversion. `Math.pow(10, -n)` is never called; no intermediate floating-point power of ten is computed. Error bound revised to 0.5 ULP (correctly rounded per ECMAScript §7.1.4.1). | tech.md Step 7, R14.6, design.md evaluator + oracle, task 13.2b/13.3 |
| P0 | Oracle in design.md Property 17 contained the same `Number(k) * Math.pow(10, -n)` step, making it share the production algorithm's defect for n ≥ 325. The oracle was not independent for the failing input range. | Oracle updated with the same string-based Step 7. The oracle is now structurally independent of the production algorithm at every step: BigInt rounding split (steps 1–6) + string decimal conversion (step 7). Added explicit independence guarantee note. | design.md Property 17 oracle |
| P1 | Property 17 "Extreme positive n" sub-property cited `ROUND(1E-20,16)=0` and the CE1 case but did not mention subnormal results or the 1E-320 family. Property-based generation strategy did not specifically target the n∈[319,335] boundary around 1E-320. | Property 17 updated: added "Subnormal results" sub-property; generation strategy extended to include n∈[319,335] around 1E-320. | design.md Property 17 |
| P1 | Known limitation in tech.md claimed "at most 1 ULP" for the final conversion error. | Revised to "at most 0.5 ULP (correctly rounded per ECMAScript §7.1.4.1)" — a tighter, proven bound now that the string conversion is used. | tech.md Known limitation |

New required test cases added (all verified against updated oracle):
- `ROUND(1E-320,330)≈1E-320` — primary counterexample; old Step 7 returned 0.
- `ROUND(1E-320,324)≈1E-320` — additional subnormal coverage.
- `ROUND(5E-324,324)=5E-324` — rounding Number.MIN_VALUE at boundary.
- `ROUND(-1E-320,330)≈-1E-320` — negative subnormal.

Unchanged: all r2.4 decisions for BigInt coefficient algorithm (Steps 1–6), overflow → #NUM!, large-integer guard, Worker lifecycle, ZIP guards, CSP, PHE replica, benchmark, and all other non-ROUND content.

## r2.4 (2026-11-29): fifth-review ROUND algorithm replacement (diff only)

Source: independent audit of r2.3 identifying two confirmed defects in the floating-point scaling algorithm.

| # | Defect in r2.3 | Change in r2.4 | Files |
|---|---|---|---|
| P0 | Floating-point scale-up overflow: when `10^n > Number.MAX_VALUE` (n ≥ 309), `x * 10^n = Infinity` and the r2.3 algorithm returned `x` unchanged. Counterexample: `ROUND(1.2345678901234567E-300, 309)` has a valid rounded result of `1.23456789E-300` but the old algorithm returned `1.2345678901234567E-300`. | Replaced the floating-point scaling algorithm entirely with a **BigInt decimal coefficient algorithm**: normalise to 15 sig digits, extract M (15-digit BigInt integer) and E via `toExponential(14)`, compute `shift = E + n`, apply Cases A–D in BigInt, convert k to Number. The algorithm never constructs `10^n` as a floating-point value. Required test: `ROUND(1.2345678901234567E-300,309)=1.23456789E-300`. | tech.md ROUND algorithm, R14.6, task 13.2b |
| P0 | Final result overflow returned `x` unchanged: when the rounded value exceeds `Number.MAX_VALUE` (e.g. k=2 for `ROUND(1.7E+308,-308)`), the r2.3 algorithm returned `x` (1.7E+308). The correct result is `#NUM!`. | Step 7 of the new algorithm checks `isFinite(result_abs)` and returns `#NUM!` on overflow. Returning `x` on overflow is explicitly prohibited. `#NUM!` propagates as an Excel error. Required test: `ROUND(1.7E+308,-308)=#NUM!`. | tech.md ROUND algorithm, R14.6, task 13.2b |
| P0 | Property 17 "Safety invariant" claimed the result is "always finite, never -0, never Infinity" but did not forbid returning `x` as a fallback; also implied that overflow on floating-point scale-up was acceptable by design. | Property 17 rewritten: Safety invariant now explicitly states the result is a finite Number, `0`, or `#NUM!` — `x` is never returned as a fallback; "extreme positive n" sub-property now cites the counterexample value not `x`; oracle fully specified as a TypeScript pseudocode function independent of the production algorithm; property-based generation strategy added covering all four Cases and both counterexamples. | design.md Property 17 |
| P1 | No independent oracle was specified for Property 17; the reference implementation could have shared the production algorithm's floating-point bug. | Oracle added to design.md Property 17: operates entirely on the string from `toExponential(14)` and BigInt; uses no floating-point in the rounding step; converts to Number only after k is computed; `#NUM!` returned when that Number overflows. Independence from the production algorithm is structural. | design.md Property 17 |
| P1 | ROUND implementation note in design.md evaluator section did not state that `#NUM!` is the correct overflow result or that returning `x` is prohibited. | Evaluator section updated: explicitly states the evaluator uses the BigInt algorithm, never floating-point scaling, returns `#NUM!` on overflow, and that returning `x` on any overflow condition is not permitted. | design.md evaluator section |

Removed: all instructions in tech.md that said to return `x` unchanged when the scaled value is not finite or when the unscaled result is not finite. Those instructions are replaced by the BigInt algorithm and the `#NUM!` rule.

Unchanged: all r2.3 decisions for Worker lifecycle, ZIP guards, CSP, PHE replica, benchmark integrity, and all other non-ROUND content.

## r2.3 (2026-11-29): fourth-review corrections (diff only)

Source: independent specification review of r2.2 (14 findings: 3 P0, 5 P1, 6 P2).

| # | Issue in r2.2 | Change in r2.3 | Files |
|---|---|---|---|
| P0 | `n > 15 → x unchanged` ROUND guard is wrong for small x: `ROUND(1E-20,16)` returns `1E-20` per spec but Excel returns `0`; the algorithm without the guard computes `0` correctly | Guard removed; algorithm runs for all finite x and all integer n; overflow/underflow detection in both scaling and unscaling steps handles extreme n correctly; two new required test cases added: `ROUND(1E-20,16)=0`, `ROUND(1E+300,-16)=1E+300`; two more for coverage: `ROUND(1E-300,-1)=0`, `ROUND(1E+308,16)` unchanged | tech.md ROUND algorithm, R14.6, task 13.2b |
| P0 | `n < -15 → 0` ROUND guard is wrong for large x: `ROUND(1E+300,-16)` returns `0` per spec but Excel returns `1E+300`; the algorithm without the guard computes `1E+300` correctly | Guard removed (same fix as above) | tech.md ROUND algorithm, R14.6, task 13.2b |
| P0 | Property 17 domain `|x| < 1e15, n ∈ [-15, 15]` excluded both defective guards; no test in the entire spec could have caught the ROUND defects | Property 17 extended: added `Extreme positive n`, `Extreme negative n`, and `Safety invariant` sub-properties covering all finite x and all integer n; BigInt oracle still used for core domain; named extreme-n test cases serve as regression anchors | design.md Property 17 |
| P1 | Worker `error`/`messageerror` after `ready` (mid-computation crash) was unhandled: state machine had no arc from `busy` on error; app would wait indefinitely | New R13.7: post-ready crash terminates worker, one restart attempt with same 10 s timeout, restart success → `ready` + visible error + user-controlled Retry (no auto-replay), restart failure → `failed`; state machine table in design.md documents `busy + error/messageerror` → `restarting`; Property 16 extended to cover this path; `WorkerClient` must attach error/messageerror listeners for the full worker lifetime | tech.md rule 8, R13.7, design.md state machine + Property 16, task 9.2–9.3 |
| P1 | `restarting` state had no ready-timeout; a failed restart could wait indefinitely | 10-second ready timeout now explicitly applies to both `starting` and `restarting` states; stated in tech.md rule 8, R13.6 amended, design.md state machine table, task 9.2 | tech.md rule 8, R13.6, design.md, task 9.2 |
| P1 | `WorkerClient` hard-coded the Vite inline constructor import, making Property 16's fake-worker test impossible without coupling to `?worker&inline` | Constructor injection specified: `WorkerClient` receives `WorkerCtor: new () => Worker` as a parameter; production passes Vite ctor, tests pass fake; documented in tech.md rule 8, design.md WorkerClient section, task 9.2 | tech.md rule 8, design.md WorkerClient, task 9.2 |
| P1 | Vite version unspecified; `?worker&inline` Blob-URL behavior could differ across major versions; CSP assumption unverified | Vite 5.x pinned; patch version must be pinned at setup and recorded in `docs/dependencies.md`; generated runtime for `?worker&inline` must be inspected on that version; CSP must not add `data:` or `'unsafe-inline'` to `worker-src`; Blob-URL failure treated as controlled startup failure | tech.md Stack, task 1 |
| P1 | ZIP guard stub (file-size-only) was implicitly permitted as a temporary state during development | Explicit security requirement: XLSX MUST NOT reach SheetJS until all Stage A checks pass; file-size-only stub not acceptable; other modules may be developed against hand-built fixtures while guard is in progress | design.md Resource guards, task 5.2 |
| P2 | R2.5(h) Playwright test for simulated worker failure lacked a concrete simulation strategy | R2.5(h) now specifies `page.addInitScript` to patch `URL.createObjectURL` to throw on the first call; test asserts: failure reason shown, Retry works, no network request, blocked fallback creates no network request | R2.5, task 12.1(h) |
| P2 | `buildPHEReplica()` did not explicitly require XLS rows to be a strict prefix of the CSV key sequence; interleaved CSV records would silently break `tail-cut` inference | Explicit requirement added: XLS rows (2–65,536) appear first in the CSV in the same order; additional CSV records follow; this is a correctness constraint on the generator | design.md Replicas, task 16.1 |
| P2 | PHE replica generation time stated as "5–30 seconds" without verification | Unverified time range removed; developer must measure on a representative laptop; threading strategy (main thread vs worker) chosen based on measured result | design.md Replicas, task 16.1 |
| P2 | Task 14 (Range Ghost impact numbers) had no stated dependency on task 13 (evaluator) | Explicit note added: task 14 requires task 13 to be complete first | task 14 |
| P2 | Benchmark re-run after Broken Rule was implied but not enforced as a gate | Task 19.4 now explicitly requires a fresh `npm run bench` run and updated `docs/benchmark-results.md` before Broken Rule is considered shipped | task 19.4 |
| P2 | `docs/dependencies.md` scope was ambiguous (`fast-check`, Vite version); no maintenance mechanism | R15.2 now defines "runtime dependency" (bundled into production build); fast-check listed if Broken Rule ships; Vite version listed; a Kiro hook on `package.json`/`package-lock.json` save reminds the developer to update the file | R15.2, design.md Kiro hooks, task 1 |

Unchanged: architecture, product principles, the four detectors and their priority, the four-day structure, all existing acceptance criteria, the CSP (no weakening), resource limits, immutability rules.

## r2.2 (2026-11-29): third-review corrections (diff only)

| # | Issue in r2.1 | Change in r2.2 | Files |
|---|---|---|---|
| P1 | Said the Blob URL is created once and reused; Vite's `?worker&inline` constructor builds a new Blob URL per worker and revokes it after load | Documented as: every (re)creation calls the Vite inline constructor, which builds a fresh Blob URL from the embedded code; no network; never cache or reuse a Blob URL | tech.md, design, task 9.2 |
| P1 | Task 12.1 did not list CSV comparison, fix preview or rule search, although R2.1/R2.5 require them | R2.5 enumerates flows (a)–(h); task 12.1 has one Playwright test per flow, re-run as flows land | R2.5, task 12 |
| P1 | No defined behavior if the worker never becomes ready | `init`/`ready` handshake with `workerId`; foreign `ready` ignored; `error`/`messageerror`/10 s timeout → one retry → visible `failed` state with Retry; client state machine; new R13.5–13.6; Property 16 extended | tech.md rule 8, R13, design, Property 16, task 9 |
| P2 | `tail-cut` lacked a defined sequence algorithm | Strict-prefix sequence match on keys in record order (duplicates kept); five must-hold cases (reordered, middle removed, duplicates) | R6.3, design, Property 7, task 15.2 |
| P2 | ROUND tested only on five values; overflow and extreme `n` undefined | Range guards (`n > 15`, `n < -15`, `|x| ≥ 1e15`, non-finite scaled value, no `-0`), stated 15-significant-digit limitation, 14 fixed cases (verified by running the algorithm), Property 17 extended with a BigInt decimal reference | tech.md, R14.6, design, task 13.2b |

## r2.1 (2026-11-29): second-review fixes (diff only, architecture unchanged)

Source: independent review of r2 (5 blocking issues + 5 improvements).

| # | Issue in r2 | Change in r2.1 | Files |
|---|---|---|---|
| P0 | Recreating the worker after cancel could fetch its script again, breaking "no network after ready"; no explicit `ready` message | Worker **inlined** into the main bundle (`?worker&inline`, Blob URL created once and reused); CSP `worker-src blob:`; worker posts `{ kind: 'ready' }`; client waits for it before sending work; Playwright covers cancel + re-analysis. Terminate-based cancel kept (cooperative cancel considered and rejected; reason in design.md) | tech.md, R2.1, R2.5, R13.3, design, Property 16, tasks 9, 12 |
| P1 | `Object.freeze` on a `Map` does not block `set/delete/clear` | Read-only `Sheet`/`WorkbookModel` classes with private `#cells`; frozen cells in **all** builds; mutation test through every public path, also in the production configuration | tech.md rule 5, R9.2, design, Property 10, task 5.4–5.6 |
| P1 | Set-based key comparison misses a duplicated record lost once; a key difference alone does not prove truncation | **Multiset** comparison; `CONFIRMED` requires keys + an explicit same-scope confirmation; "records missing" (fact) separated from "likely cause" (`tail-cut` / `limit-hit` / `unknown`, always labeled inferred) | R6, glossary, design, Property 7, tasks 15, 16 |
| P1 | Three conflicting descriptions of the limits; not all checkable before SheetJS | Split into **file limits** (stop import; stage A before SheetJS, stage B right after) and **formula limits** (mark one cell `Unsupported`) | tech.md, R1.3, R1.5, R1.6, design, Property 15, tasks 3, 5 |
| P1 | Imposter runs counted non-empty cells but took the majority over formulas only, so constants between two formulas could be flagged | Run requires formula density ≥ 2/3; the hard-coded rule needs the nearest formula neighbours (within 2 cells) on both sides to share the majority pattern; new Property 6b | R5, glossary, design, Properties 6/6b, task 7 |
| + | `hasHeader` missing from the worker protocol | Added, with `sameScopeConfirmed` | design |
| + | ZIP guard only checked total uncompressed size | Entry count ≤ 10,000; central directory ≤ 10 MB; per-entry size; ZIP64 rejected | tech.md, design |
| + | IF / IFERROR / ROUND underspecified | Lazy IF; IFERROR catches Excel errors only (not `Unsupported`); ROUND half away from zero with scaled-value normalization (algorithm verified on 2.675, 1.005, −0.125, 0.285, 1234.5); comparison ordering; new Property 17 | tech.md, R14.6, design, task 13 |
| + | `package.json` absent from the structure | Added, with `vite.config.ts`, `index.html` and `worker/client.ts` | structure.md |
| + | Reinhart–Rogoff range cited through a secondary summary | Primary paper cited; page/footnote to be confirmed in the PDF before quoting | docs/sources.md |
| + | Credit deadline given as "end of Dec 1" | Exact time: Dec 1, 12:00 PM PT = 23:00 Riyadh (verified on the official rules page) | tasks, guide, docs/sources.md |

## r2 (2026-11-29): review fixes before any code

Source: external engineering review of r1 (10 findings) plus two additional issues found while applying it.

| # | Issue in r1 | Change in r2 | Files |
|---|---|---|---|
| 1 | `default-src 'self'` still allows same-origin `fetch` | Full CSP with `connect-src 'none'`; "ready" state defined; Playwright network-silence test from ready through every flow | tech.md, R2, design, tasks 1, 12 |
| 2 | Truncation marked `CONFIRMED` on record count alone | `CONFIRMED` only via key comparison (even when counts are equal); count-only becomes `HIGH` with a stated equal-scope assumption; `NOTE` for extra records; duplicate keys reported | R6, design, Property 7, task 15 |
| 3 | Size limit ignored decompression (zip bombs) | Resource limits table; ZIP central-directory check before SheetJS; cell, sheet, formula, depth and CSV limits | tech.md, R1.3, R1.6, design guards, Property 15 |
| 4 | A busy worker cannot receive a cancel message | Cancel = `worker.terminate()` + fresh worker; `requestId` on all messages; stale results dropped | tech.md, R13.3–13.4, design, Property 16 |
| 5 | Evaluator semantics underspecified | Semantics table (blanks, text, booleans, errors, cached values, cross-sheet); `Unsupported` propagates and is never shown as a number; agreement-rate threshold | tech.md, new R14, design, Property 14 |
| 6 | Range Ghost: siblings limited to the same function within ±20 cells; numeric formula cells wrongly ended the block | Sibling = any aggregate in the same row/column with a parallel, aligned range; numeric formulas count as data, only overlapping aggregates end a block | R4, glossary, design, Property 5 |
| 7 | Benchmark required all four detectors while Broken Rule was optional | Benchmark covers every shipped detector; an unmeasured detector does not ship, or is labeled "experimental, not measured"; definition of "done" | R10.1–10.5, tasks 18–19 |
| 8 | `ReadonlyMap` does not prevent runtime mutation; 10-hex SHA-1 IDs | Deep-freeze in dev/test builds; copy-on-write overlay; IDs = SHA-256, 16 hex | tech.md, R8.5, R9.2, design |
| 9 | SheetJS taken as "latest" from the CDN | Exact version pinned; lockfile committed; dependency list with licenses; clean-build check | tech.md, new R15, tasks 1, 23 |
| 10 | No list of sources for the historical cases | `docs/sources.md` with verified sources and required wording | product.md, docs/sources.md |
| 11 | *(new)* `connect-src 'none'` would block the replica files planned under `public/demo/` (they would need `fetch`) | Replicas are generated in memory by `src/demo/replicas.ts`; the script reuses the same functions | tech.md, structure.md, R11, design, tasks 11, 16 |
| 12 | *(new)* r1 said PHE described the XLS limit; PHE's statement says "exceeded the maximum file size" and does not mention Excel | Wording corrected: PHE's statement first, then press reports about XLS | product.md, docs/sources.md |
| 13 | Stage-A bounded archive extraction alone did not bound the worksheet-shaped object graph allocated by SheetJS before Stage B | Stream worksheet XML before SheetJS and enforce conservative cell-count, row/column and dense-array address limits; pass SheetJS a copy of the validated bytes to preserve the original input and hash | `src/io/sheetBudget.ts`, `src/io/guards.ts`, `src/io/importWorkbook.ts`, tests, `tech.md`, K5 evidence |

Unchanged: architecture, product principles, the four detectors and their priority, the five-day structure.


## 2026-12-04 — production correction: negative numeric underflow

- Centralized the worksheet minimum and canonicalization rule in `src/core/numericDomain.ts`, shared by the workbook model, evaluator coercion and formula tokenizer.
- Numeric text coercion now inspects the decimal significand when JavaScript conversion collapses a non-zero value to IEEE zero. Negative non-zero underflow becomes worksheet +0; exact signed-zero text remains signed.
- Formula tokens retain their original lexeme only when a non-zero numeric literal is below the worksheet minimum. The evaluator applies a unary sign to that literal before canonicalization, so negative literal underflow (including `ROUND(-1E-320,330)`) becomes +0 while exact `-0` and negative normal inputs that round exactly to zero remain -0.
- Added regression coverage for negative text underflow, negative formula literals, chained unary signs, percent, ROUND, exact signed zero, AST formatting and computed negative subnormal results.
- This is an implementation correction for the owner-approved D-03/D-04 worksheet-domain interpretation. No requirements or security controls were changed.


## 2026-12-05 — pre-SheetJS worksheet allocation limits

- Added a streaming SpreadsheetML worksheet scanner inside Stage A. It processes bounded text slices from the already bounded decompression stream and does not retain full worksheet XML.
- Enforces XML part and aggregate limits, worksheet cell-element count, row/column indices and a dense-array address-footprint budget before SheetJS allocates the workbook model.
- SheetJS now receives a defensive copy of the validated input bytes; the original validated byte buffer remains unchanged and is the source for the workbook hash.
- This narrows the attacker-controlled worksheet shape before parser allocation. The numeric CI measurement is empirical for its Linux runner only; it is not a universal browser/OS memory proof and does not accept XLSX/XLS imports.

### 2026-12-05 — measured worksheet-preflight boundary

- Linux CI run 47457357679 measured the synthetic boundary file at 99,960 cells / 983,100 dense slots: baseline RSS 141 MiB, peak 211 MiB, +70 MiB. The measurement is repeatable at the recorded runner/runtime, but does not assert a universal bound across operating systems, browsers or memory allocators.
- Chromium 159, Firefox 159 and WebKit 27.2 production-preview smoke tests passed on the same Linux runner. Cross-engine coverage does not replace Windows/macOS/mobile testing or an independent security review.


### 2026-12-05 — PR #17 merged and exact-main evidence

- PR #17 merged to `main` as `a2d8b9b1fb612aed460d225aea5cb0d9e55e8e13` after passing exact-head CI and then exact-main CI.
- Exact-main verification: 538 tests / 25 files; 16 Playwright tests across Chromium, Firefox and WebKit (Linux); zero npm audit vulnerabilities; Stage-A worksheet preflight memory probe +67 MiB over baseline at 99,960 cells / 983,100 dense slots.
- GitHub Pages deployment and live-site smoke test passed on the same SHA. The submission file and its challenge URLs/titles were not changed.
- Release boundary remains fail-closed: independent security review, complete BIFF worksheet/XLS parse-resource evidence, and broader OS/device evidence remain outstanding; user-file import remains disabled.


### 2026-12-05 — PR #18 and latest repository-head reconciliation

- PR #18 merged the audit/task/K5/README/spec-changelog reconciliation as documentation-only changes; it did not alter application code or runtime configuration.
- Latest `main` head: `dc58da333bf426ba7ebaece5d5ceeaf49683c830`. CI 47458717233 passed 538 unit/property tests, 16 browser tests, production build/CSP and npm audit (zero vulnerabilities); memory probe measured +68 MiB over baseline at 99,960 worksheet cells / 983,100 dense slots.
- Pages deployment 47458717243 and public live-site check 47458817241 passed on the same head.
- The Devpost submission file remained unchanged. The final top-level open task is the deliberate XLSX/XLS user-file import security-acceptance gate; imports remain disabled.


### 2026-12-05 — PR #20: GitHub Actions Node 24 maintenance

- Upgraded checkout to v7.0.1, setup-node to v7.1.0, upload-artifact to v7.0.0, upload-pages-artifact to v5.0.0 and deploy-pages to v5.0.1. Every action is pinned to its verified full commit SHA; setup-node selects Node 24 and disables automatic package-manager caching.
- Updated CI, Pages and live-site workflows consistently. PR-head CI ran twice and live-site smoke succeeded without Node 20 deprecation warnings; the exact merged-main CI, Pages deployment and post-deployment Live Check also passed.
- Latest main verification: SHA `71a223777b2bf1b71aeba1c5fb1a53fc686fb2e6`, 538 unit/property tests, 16 Playwright tests, npm audit zero vulnerabilities, memory probe +73 MiB above baseline at 99,960 cells / 983,100 dense slots. Pages and live checks succeeded on the same SHA.
- Security acceptance remains unchanged: arbitrary user XLSX/XLS import is disabled pending independent review and full BIFF/XLS parse-resource evidence.
