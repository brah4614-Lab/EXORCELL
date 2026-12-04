# EXORCELL — Final Release Readiness Audit

**Audit date:** 2026-12-04  
**Audited repository:** `brah4614-Lab/EXORCELL`  
**Baseline `main` before this mitigation:** `12ea0932385c71f4b52c4d3760aea1c9f86f59d3`  
**Current release posture:** NOT READY for user-file import or hackathon submission.

## 1. Verified repository and CI state

At the baseline SHA above:
- PR #10 (numeric underflow fix) was merged.
- PR #9 (K3 task/evidence record) was merged.
- `main` CI run [47304267788](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47304267788) passed: 20 test files, 396/396 tests, production build, Network/CSP guard, Playwright 10/10 and dependency audit with 0 vulnerabilities.
- GitHub Pages deployment [47304267770](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47304267770) succeeded.
- Live-site check [47304373586](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47304373586) succeeded for the same baseline SHA.
- PR #9 and PR #10 are closed with `merged=true`.

These results establish that the repository build and its current browser flows pass. They do **not** establish acceptance of the XLSX security gate.

## 2. Blocking file-import findings

### 2.1 XLSX Stage-A remains unaccepted
`docs/dependencies.md` explicitly labels `@zip.js/zip.js` as a validation candidate and says acceptance remains blocked on adversarial testing and memory-bound evidence. The implementation has substantial structural checks, bounded sequential decompression and CRC validation, but the remaining acceptance evidence is incomplete.

### 2.2 OOXML package relationships are not semantically validated
`src/io/fileType.ts` currently checks that the normalized names for `[Content_Types].xml`, `xl/workbook.xml` and `xl/_rels/workbook.xml.rels` exist, that the content-types text mentions a supported workbook content type, and that the workbook relationships text contains a `<Relationships>` opening tag. It does not verify the package-root `_rels/.rels` OfficeDocument relationship target, nor verify that workbook sheet relationship IDs resolve to safe worksheet targets. Existing `minimalXlsxEntries()` fixtures use empty `<Relationships/>` documents, so current tests do not close this semantic validation gap.

### 2.3 Cancellation is not checked inside one decompression stream
`src/io/guards.ts` checks `AbortSignal` between entries. Its `WritableStream.write()` callback enforces actual byte budgets, but does not check the signal for every decompressed chunk. The existing cancellation test aborts before import starts; it does not prove cancellation during a single large entry.

### 2.4 Memory-bound evidence is incomplete
The validator retains only selected manifest payloads, each under a small cap, but there is no documented worst-case peak-memory measurement for the complete 25 MB compressed-file / 200 MB expanded-budget scenario. A small-fixture `retainedPayloadBytes` assertion is not a worst-case memory proof.

### 2.5 Production initial-load asset evidence is incomplete
The shared E2E recorder in `tests/e2e/fixtures.ts` starts after the page reaches worker-ready. Current flows assert no requests after ready; they do not provide a dedicated assertion over initial-load requests proving that no WASM or external worker asset was fetched before ready.

### 2.6 Truncation test title overstates its coverage
`tests/io/stageAFallthrough.test.ts` calls its test “every truncation”, but the loop advances by approximately `floor(valid.length / 97)`. It samples roughly 98 prefix lengths, not every possible truncation length. The 400-run byte-corruption loop is also a sampled regression check on a small fixture, not a proof of complete adversarial coverage.

### 2.7 XLS CFB/BIFF validation is preliminary
`src/io/cfb.ts` performs a minimal, bounds-checked CFB walk and checks for a `Workbook`/`Book` stream beginning with a BIFF BOF record. Current tests establish a small set of regular/mini-stream and rejection cases; they do not constitute a full adversarial CFB/BIFF security acceptance suite.

## 3. Product-surface mismatch found at baseline

At the audited baseline, the UI exposed a file picker and drag/drop for `.xlsx`/`.xls`; `App.openFile()` read the selected file into an ArrayBuffer and the worker forwarded it to `importWorkbook()`. Meanwhile, the dependency record still described the XLSX validator as not accepted. The README and Devpost draft described user-file import as available.

This is a release-control mismatch. The safe interim state is to pause all user-supplied XLSX/XLS processing, including XLS until its own CFB/BIFF acceptance review is complete, while preserving the in-browser generated replicas.

## 4. Other open release tasks

The source task plan still has 41 unchecked items. Relevant areas include:
- complete import pipeline/file-type relationship validation and Stage-A acceptance (tasks 5.1–5.2, 5.5–5.6);
- worker implementation proof and UI/E2E acceptance where task-level evidence is still incomplete;
- evaluator calibration at the 99% threshold;
- CSV multiset/limits acceptance;
- benchmark improvements and documentation polish;
- final clean-install/build/test/E2E task;
- README, demo video and final submission preparation.

Tasks 22–27 remain owner-gated; no repository visibility change, public video upload or Devpost submission is authorized by this audit.

## 5. Interim mitigation

The separate branch `fix/pause-unverified-user-file-import` is being prepared from the audited baseline. Its intended changes:
- block direct user XLSX/XLS imports at the `importWorkbook()` boundary before parser/SheetJS activity;
- remove the file picker and drag/drop UI while the gates are pending;
- preserve only the internally generated, in-browser replica path through an explicit internal option;
- add unit and browser tests proving direct imports stop before SheetJS and replicas remain functional;
- update README, dependency record and Devpost draft so they do not claim user-file import is currently available.

This is a temporary release safeguard, not completion of the XLSX/XLS security gate. It must pass full CI before integration.

## 6. Re-enable criteria

Do not re-enable user-file import until all relevant criteria pass:
1. Semantic OOXML package-root and workbook relationship validation with adversarial fixtures.
2. Mid-entry cancellation tests on a single large decompression stream.
3. Worst-case memory-bound evidence under the documented compressed and expanded limits.
4. Initial-load production network audit proving no unexpected WASM/worker asset fetch.
5. Exhaustive or accurately named truncation coverage with reproducible test output.
6. Separate adversarial CFB/BIFF acceptance for XLS, or keep XLS disabled.
7. Full CI and browser tests on the exact integration commit.
8. README/dependency/Devpost documentation synchronized with the accepted feature set.

## 7. Current limitations and known issues

- Codespaces full-suite SIGTERM in `tests/io/sheetjs.test.ts` has recurred in K1–K4. Its root cause remains unknown. Remote CI at baseline passed; the local failure is not relabeled as a pass.
- Kiro hook execution evidence remains partial as recorded in `docs/kiro-usage.md`.
- Synthetic benchmark results are not real-world accuracy evidence; README properly labels them synthetic.
- User-file import is not ready for release until the gates above are closed.



## 8. Mitigation delivery and PR verification — 2026-12-04

- **Safety branch:** `fix/pause-unverified-user-file-import`.
- **Final branch head:** `63688d8b605a68ce3967168b680b715a126e45fa`.
- **Base:** `main` at `12ea0932385c71f4b52c4d3760aea1c9f86f59d3`; the mitigation branch is two commits ahead and had no behind commits when reviewed.
- **PR:** [#11](https://github.com/brah4614-Lab/EXORCELL/pull/11), open and unmerged at the time of this addendum.
- **First CI attempt:** run [47313524937](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47313524937) failed because synthetic parser/network/Stage-A tests had not declared their internal-fixture option after the default-deny import policy was introduced. No production defect was indicated by those failures. The test fixture calls were corrected explicitly; the user-file rejection test remained untrusted.
- **Final CI on the exact PR head:** run [47314082748](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47314082748) completed successfully:
  - TypeScript: success.
  - Unit/property tests: 20/20 files; 397/397 tests passed.
  - Production build: success.
  - Network/CSP guard: success.
  - Playwright E2E: 10/10 passed.
  - Dependency audit: 0 vulnerabilities.
- **Current application behavior on the mitigation branch:** direct user-supplied XLSX and XLS imports are disabled at the import API before bytes are inspected or SheetJS is called; the file picker and drag/drop controls are removed. Built-in in-browser generated replicas remain available through the explicit internal-only path.
- **Documentation status:** README and dependencies now disclose that user-file import is not accepted; the Devpost package is prominently marked **DRAFT — NOT READY FOR SUBMISSION**, and its test/security claims are limited to verified evidence.
- **No merge or deployment occurred as part of this PR at the time recorded.** The owner-gated Devpost submission, video upload and repository visibility were not changed.

The import pause is a temporary release safeguard. Re-enabling XLSX/XLS requires the independent acceptance items in section 6, a reviewed implementation and fresh CI on the exact integration commit.
