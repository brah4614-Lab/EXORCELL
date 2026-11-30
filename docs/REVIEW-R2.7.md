# EXORCELL r2.7 Independent Engineering Review

**Date:** 2026-11-30  
**Reviewed baseline:** r2.6 at `84ba627edf07cb5696bdbdb7394f23deea352372`  
**Review branch:** `spec/r2.7-review`  
**Latest specification corrections:** EXR-012 through EXR-015.  
**Current review branch HEAD:** [live branch reference](https://github.com/brah4614-Lab/EXORCELL/tree/spec/r2.7-review).  
**Disposition:** Corrections recorded; NOT APPROVED as an implementation baseline yet.

This is a specification-only review. No application code has been implemented, built, tested, certified, or deployed. r2.6 and `main` remain unchanged. Do not merge or start implementation until the remaining cross-document checks and owner approval are complete.

## Findings and disposition

| ID | Severity | Finding | Specification disposition | Evidence still required |
|---|---|---|---|---|
| EXR-001 | P0 | Excel worksheet subnormal behavior conflicted with ROUND examples | Corrected: non-zero imported/computed worksheet values below `2.22507385850721E-308` canonicalize to positive zero; exact `-0` is preserved | Verify exact boundary semantics against Microsoft source and add executable boundary tests |
| EXR-002 | P1 | Eager Unsupported marking conflicted with lazy IF | Corrected in parser/evaluator/search language and Property 14 | Implement and run lazy-branch regressions |
| EXR-003 | P1 | ZIP preflight relied on declared sizes | Specification now requires bounded streaming inflate, actual-byte limits, CRC-32, size equality and structural checks before SheetJS | Exact candidate `@zip.js/zip.js@2.25.1` selected; pinned declarations and source inspected; adversarial ZIP tests and memory-bound evidence |
| EXR-004 | P1 | Range Ghost could repeatedly scan sheet-wide formulas | Per-sheet pre-indexing and dense-formula benchmark requirement added | Benchmark implementation; no complexity/performance claim yet |
| EXR-005 | P1 | ZIP/CFB magic bytes do not prove Excel document type | OOXML package / CFB Workbook-or-Book + BIFF BOF validation added | Positive and negative container fixtures |
| EXR-006 | P2 | CSP could conflict with inline styling | CSP violation and runtime inline-style checks added to task 12.2 | Playwright run against production preview |
| EXR-007 | P1 | Negative zero was incorrectly normalized to positive zero alongside subnormal values | Initial correction recorded; EXR-008 closes remaining algorithm/oracle contradictions | See EXR-008 |
| EXR-008 | P1 | The `< minimum-normal` predicate also matched exact `-0`; ROUND and oracle zero exits returned `+0` | Corrected: preserve exact signed zero, canonicalize only non-zero subnormals, and add explicit tests | Execute fixtures before approval |
| EXR-009 | P1 | Requirements conflated exact decimal rounding-to-zero with non-zero final-conversion underflow; Property 17 implied negative results were non-negative | Corrected: exact decimal zero retains sign; final binary64 underflow becomes worksheet `+0`; finite non-zero outputs retain sign | Execute fixtures before approval |
| EXR-010 | P1 | ROUND's conversion step could return a non-zero binary64 subnormal with a negative sign instead of flushing it at the worksheet boundary | Corrected: all non-zero subnormal final conversions flush to positive zero; added a focused regression | Execute fixtures before approval |
| EXR-011 | P1 | ZIP inflater dependency was unresolved and the integration contract did not establish bounded streaming, strict parsing, overlap coverage or nested-worker behavior | Selected `@zip.js/zip.js@2.25.1` native-core subpath as a candidate to avoid WASM/ZipFS; strict API requirements and ZIP64 rejection remain in EXORCELL preflight | Adversarial archive fixtures, actual-byte budget tests, CRC/data-descriptor tests, memory-bound evidence and production network-silence/CSP/worker validation |
| EXR-012 | P1 | ZIP option scopes were conflated; normalized duplicate detection was described without requiring `checkAmbiguity`, and per-entry checks were not explicitly bound to `getData()` | Corrected API contract: `getEntries()` owns strict filename validation, normalization and ambiguity/duplicate checks; `getData()` owns CRC, overlap and local-header/data checks; worker suppression is explicit on reader and entry reads | Pinned v2.25.1 declarations and source inspected; add integration fixtures proving each option is active at the correct call site |
| EXR-013 | P2 | The phrase “Unicode case folding” did not pin a Unicode version or distinguish full Default Case Folding from JavaScript lowercasing; normalized duplicate detection could vary by implementation | Require Unicode NFC plus pinned-version Unicode Default Case Folding, not locale-sensitive lowercasing; add multi-code-point and sigma-variant collision fixtures | Pin the Unicode data/version and execute normalization fixtures in the implementation |
| EXR-014 | P1 | The overlap-validation contract implicitly assumed `getData()` was available for every ZIP entry; the public `DirectoryEntry` type does not expose it, so directory-entry local-header/data ranges could escape the library's per-entry overlap checks | Require independent Stage-A local-header/data-descriptor parsing and occupied-range overlap validation for every central-directory entry; reject directory entries with non-zero payload or data-descriptor flags; retain zip.js overlap checks for regular files as defense in depth | Add adversarial directory-entry overlap, malformed directory header and directory payload fixtures; cover data descriptors both with and without the optional signature; verify all entry ranges are covered before SheetJS |
| EXR-015 | P2 | Unicode normalization specified NFC followed by case folding but did not re-normalize the folded output, leaving canonical-equivalence handling underspecified when folding introduces combining sequences | Pin the operation order to NFC → Unicode Default Case Folding (default non-Turkic mapping) → NFC, and add canonically equivalent combining-sequence fixtures | Pin Unicode version and execute canonical-equivalence fixtures in the implementation |

## Remaining specification consistency checks

- Requirements 1.2 and 1.6 align with design, tech and tasks on document structure and actual ZIP integrity; targeted phrase-level scan completed.
- Numeric boundary, signed-zero and ROUND semantics were cross-checked across requirements, design, tech, oracle, tasks and sources; the oracle's extreme-small negative branch was also corrected to return `-0`; exact decimal zero and final conversion underflow are distinguished. EXR-010 further clarifies that a non-zero subnormal binary64 conversion must flush to worksheet `+0`. Executable tests remain pending.
- Unsupported propagation is path-sensitive and preserves lazy IF across requirements, design, tech, tasks and rule-search preconditions.
- ZIP candidate and exact version are recorded. Pinned v2.25.1 declarations and source confirm the option scopes and native-core entry point. EXR-012 corrects option placement; EXR-013/015 pin Unicode filename canonicalization to versioned NFC → Default Case Folding → NFC; EXR-014 requires independent local-header/data-descriptor and occupied-range validation for every entry, including directories. Executable adversarial fixtures, actual-byte budget tests, peak-memory evidence and production network-silence validation remain pending.
- Range Ghost indexing and CSP requirements are specifications only until measured/tested.

## Delivery feasibility risk

The five-day plan remains aggressive and is not yet supported by implementation-time evidence. Day 1 contains scaffolding, parser/addressing, pattern normalization, the highest-risk XLSX Stage-A guard, and the first detector; EXR-014/015 further expand the ZIP acceptance work to all-entry local-header/data-descriptor range validation and pinned Unicode canonicalization. This is a delivery risk, not proof that the plan is impossible. Protect the Stage-A security gate and the production network-silence/integration tests first. Keep Broken Rule (task 19) and patched-copy download (task 22) cuttable as already specified; do not reduce the import security gate or label an untested XLSX path usable. Reserve time for the full clean build/test/e2e gate (task 23) before deployment or submission, and retain the existing owner-approval gates.

## Verification status

| Item | Status |
|---|---|
| r2.6 source baseline inspected | Complete |
| Fifteen findings recorded | Complete |
| Normative r2.7 corrections in requirements/design/tech/tasks/sources/changelog | Complete, subject to final consistency and executable validation |
| Branch commits and ref state | Verified |
| Targeted cross-document consistency scan | Complete |
| Full semantic validation against executable fixtures | Pending |
| Application implementation/build/tests | Not started |
| Security/performance/browser validation | Not run |
| Baseline approval | Not granted |
| Merge to main | Not performed |

Correction commits include the earlier r2.7 fixes and the latest ZIP contract updates: `3377fefdf0d6f0b5b48f271f7dcc3ccfdeeaaf26`, `66e33344faef7ff2b5daaa05bfacf35353f495a1`, `b8c8432b739192ba2474aa3f09fcca6d4eaff60b`, and `b34ca7220410e0edf69d44d2c06364e84c3aa2a5`.

## Primary sources

- Microsoft Learn, *Excel Worksheet and Expression Evaluation*, Numbers section:  
  https://learn.microsoft.com/en-us/office/client-developer/excel/excel-worksheet-and-expression-evaluation
- zip.js v2.25.1 package metadata (version, license, exports):  
  https://raw.githubusercontent.com/gildas-lormeau/zip.js/v2.25.1/package.json
- zip.js v2.25.1 public API declarations (`ZipReader`, `GetEntriesOptions`, `ZipReaderOptions`, `FileEntry`, `DirectoryEntry`):  
  https://raw.githubusercontent.com/gildas-lormeau/zip.js/v2.25.1/index.d.ts
- zip.js v2.25.1 reader implementation (filename normalization, duplicate detection, local-header validation, data descriptors and overlap ranges):  
  https://raw.githubusercontent.com/gildas-lormeau/zip.js/v2.25.1/lib/core/zip-reader.js
- zip.js v2.25.1 native core entry point:  
  https://raw.githubusercontent.com/gildas-lormeau/zip.js/v2.25.1/lib/zip-core-native.js
