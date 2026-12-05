# EXORCELL — Final Release Readiness Audit

**Audit opened:** 2026-12-04  
**Audited repository:** `brah4614-Lab/EXORCELL`  
**Baseline `main` before this mitigation:** `12ea0932385c71f4b52c4d3760aea1c9f86f59d3`  
**Historical pre-submission posture:** NOT READY for user-file import or hackathon submission.  
**Current status (2026-12-05):** Devpost submission is owner-reported as submitted at 00:58 Riyadh before the 01:00 close; the public demo is deployed and live-checked; untrusted user-file XLSX/XLS import remains NOT ACCEPTED and disabled.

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


## 9. Final integrated state — post-PR #11

**Verification timestamp:** 2026-12-04, 10:25 UTC  
**Current `main`:** `2c181641c3580fed8175561a1367baf3771064bb`

### 9.1 Security mitigation integrated

- PR [#11](https://github.com/brah4614-Lab/EXORCELL/pull/11) was merged on 2026-12-04 at 10:19:23 UTC.
- Merge commit: `2c181641c3580fed8175561a1367baf3771064bb`.
- `USER_FILE_IMPORT_ENABLED` is explicitly `false`.
- The import API rejects untrusted XLSX/XLS requests before inspecting their bytes or invoking SheetJS.
- The file picker and drag/drop entry points are removed from the public UI.
- Generated in-browser replicas remain available through the explicit internal-only import path.
- README, dependency record and Devpost draft now state that user-file import is disabled and that the submission package is not ready.
- The public site remains an illustrative-replica demo; it is not currently a general-purpose user-workbook auditor.

### 9.2 Post-merge verification on the exact current main SHA

GitHub Actions CI run [47315477665](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47315477665) passed on `2c181641c3580fed8175561a1367baf3771064bb`:
- TypeScript: success.
- Unit/property tests: 20/20 files, 397/397 tests passed.
- Production build: success.
- Network/CSP guard: success.
- Playwright E2E: 10/10 passed.
- Dependency audit: 0 vulnerabilities.

GitHub Pages deployment [47314819240](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47314819240) succeeded on the same SHA.

Live-site check [47314927840](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47314927840) also succeeded on the same SHA.

These results validate the mitigated public demo. They do not validate user-file import, because that path is intentionally disabled.

### 9.3 Current task-plan status

At this SHA, `tasks.md` records 31 checked task/subtask entries and 41 unchecked entries.

The principal import blockers remain open:
- **5.1:** document/container identification has basic checks, but OOXML package-root and workbook relationships are not semantically validated.
- **5.2:** Stage-A has substantial structural ZIP checks, sequential bounded inflation, CRC verification and adversarial fixtures, but the security-acceptance evidence remains incomplete for mid-entry cancellation, worst-case memory bounds and initial-load asset auditing. The sampled truncation loop must not be described as exhaustive.
- **5.5–5.6:** the broader import/model acceptance and production-configuration non-mutation criteria have not been formally closed in the task plan.

The CFB/BIFF recognizer remains preliminary. Do not enable XLS merely because the ZIP/XLSX gate is later accepted.

Other outstanding task areas include the findings-ID invariant, real-worker integration evidence, evaluator calibration at the specified 99% threshold, Range Ghost impact numbers, CSV limit/sequence coverage, PHE replica acceptance, benchmark follow-up, UI/export completion and final clean-build/release checks.

Tasks 22–27 remain unchecked. This audit does not authorize a Devpost submission, public video upload or repository visibility change.

### 9.4 Official submission deadline discrepancy

The internal task plan says **18:00 Riyadh on 4 December 2026**. The official Kiroween rules instead state **4 December 2026 at 2:00 PM Pacific Standard Time**.

The official deadline converts to **5 December 2026 at 01:00 Riyadh time (UTC+3)**. Source: https://kiroween.devpost.com/rules

Use the official rules as the deadline authority; update the internal date in a separately reviewed documentation change. No submission has been made or authorized by this audit.

### 9.5 Next work package — K5: XLSX/XLS security acceptance

K5 should be a dedicated security-acceptance workstream, not a general feature sprint. Keep `USER_FILE_IMPORT_ENABLED=false` throughout K5.

Recommended order:

1. **OOXML semantic validation:** validate the package-root `_rels/.rels` OfficeDocument relationship, its target, workbook relationship IDs and worksheet targets; reject missing, external, duplicated, traversing or mismatched targets. Add malformed and adversarial relationship fixtures.
2. **Mid-entry cancellation:** make cancellation observable during a single large decompression stream, stop the inflater promptly, return a typed import cancellation and prove SheetJS is never called.
3. **Worst-case resource evidence:** define and measure peak memory for the documented compressed and decompressed limits, including manifest retention and inflater buffers. Record method, environment and observed peak; do not infer a memory bound from the byte counters alone.
4. **Initial-load network audit:** capture production requests from navigation start through worker-ready, and prove no external worker or WASM asset is fetched. Preserve the existing post-ready network-silence checks.
5. **Adversarial test accuracy:** either test every truncation offset for the bounded fixture or rename the sampled test accurately; add deterministic coverage for the omitted attack surfaces without claiming the 400-run mutation check is a proof.
6. **Separate CFB/BIFF acceptance:** build adversarial legacy-XLS fixtures and verify FAT/DIFAT, directory, mini-stream, chain bounds/cycles, BOF and parser handoff. Keep XLS disabled if this is not independently complete.
7. **End-to-end gate:** prove that no user-supplied bytes reach SheetJS before every relevant gate passes; run the full CI and browser suite on the exact candidate commit.
8. **Controlled re-enable:** only after independent review and owner approval, enable each accepted format explicitly. XLSX acceptance must not implicitly enable XLS.

K5 completion means an evidence-backed security decision. A green CI run alone is not sufficient. The public demo may remain available with built-in replicas while user-file imports stay disabled.

**Current release decision:** NOT READY for user-file import and NOT READY for Devpost submission. The mitigation is integrated, deployed and verified; the remaining security gates and owner-gated submission actions are still open.

## 10. K5 evidence — 2026-12-04

Full evidence, method and numbers: `docs/k5-security-evidence.md`. Branch `security/k5-ooxml-semantic-validation-20261204`, from `main` `a70dbce7160d30e09c7b214dbc1a3948a162604f`. `USER_FILE_IMPORT_ENABLED` stays `false`.

| Finding | K5 status |
|---|---|
| 2.2 OOXML relationships not semantically validated | **Closed in code and tests.** Namespace-aware validation with `saxes` 6.0.0 (Transitional and Strict), `_rels/.rels` retained by Stage A, 69 deterministic cases, every rejection leaves SheetJS uncalled. |
| 2.3 No cancellation inside one decompression stream | **Closed at library level.** Abort is read on every inflated chunk; typed `ImportCancelled`; a 64 MB single entry stops early and SheetJS is not called. The app still cancels by terminating the worker; the signal is not wired through the worker. |
| 2.4 Memory-bound evidence incomplete | **Partly closed.** Stage A measured in Chromium 159 and Node 24 at the file and expansion limits; a real defect was found and fixed (zip.js chunk size 256 KiB → 16 KiB, S2 +359 → +111 MiB). **Still open:** SheetJS parse-phase memory (+505 MiB for 2,000,000 cells, Stage B runs after allocation), one browser/OS only. |
| 2.5 Initial-load asset evidence incomplete | **Closed.** Recorder attached before navigation; only `/`, the JS and CSS assets and one `blob:` worker; no WASM, no worker file, no non-document/script/stylesheet requests; control test proves the method sees worker requests. |
| 2.6 Truncation test title overstates coverage | **Closed.** Sampled test renamed; every-offset test added for a small fixture; mutation check labelled a seeded sample. |
| 2.7 XLS CFB/BIFF preliminary | **Hardened, not accepted.** Full chain/overlap/tree/selection validation, BOF plus globals record walk, 32 adversarial cases; BIFF beyond the globals substream, directory ordering, SheetJS BIFF memory and independent review remain open. |

**K5 decision:** XLSX NOT ACCEPTED. XLS NOT ACCEPTED. Direct user-file import remains disabled. Release status is unchanged: NOT READY for user-file import and NOT READY for Devpost submission until the open items above, an independent review and owner approval are done.


## 11. Post-submission and K5 integration reconciliation — 2026-12-05

**Current main:** `28ffcc5ed3b3f775391941587700f357bfb473f7`  
**PR:** [#13](https://github.com/brah4614-Lab/EXORCELL/pull/13), merged.  
**Owner-reported Devpost submission:** 2026-12-05 00:58 Riyadh time, before the official 01:00 close. The form/video content was not independently retrieved in this audit; no edits to the submitted entry or its submitted video were made.

### 11.1 Post-merge verification on exact `main` SHA

- CI [47448777541](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47448777541): success on the exact merge commit; TypeScript, **24/24 test files and 530/530 unit/property tests**, production build, Network/CSP guard, **13/13 Playwright E2E tests**, dependency audit (**0 vulnerabilities**).
- GitHub Pages deployment [47448777601](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47448777601): success on the same SHA.
- Live-site smoke test [47448876755](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47448876755): **1/1 passed** against the public site; verifies the published build loads and has zero network requests after ready.
- The public repository and application remain available. These results verify the mitigated replica demo; they do not validate user-file XLSX/XLS import, which remains disabled.

### 11.2 Correctness and resource remediations integrated by PR #13

- CSV: transfer file bytes to the worker rather than duplicating a 50 MB UTF-8 string in the UI; enforce strict UTF-8 decoding, 50 MiB input size, 250,000 rows, 256 columns, 2,000,000 fields and 1 MiB per field; handle incomplete/blank key columns as a visible incomplete NOTE, never a false no-loss/CONFIRMED result.
- Fix preview: retain the 200-change display bound but compute the full affected-change count and visibly disclose truncation.
- Evaluator: preserve Excel's positive-zero normalization for unary-negative underflowing numeric-text expressions while preserving exact negative zero; add quoted-underflow regression cases.
- Calibration and finding IDs: test the exact 99% low-confidence boundary and the deterministic 16-hex SHA-256 ID contract.
- K5: namespace-aware OOXML relationship checks, sequential bounded ZIP extraction and CRC/overlap checks, chunk-level cancellation, CFB/BIFF structural hardening and initial-load asset evidence. Full details remain in `docs/k5-security-evidence.md`.

### 11.3 Remaining blockers — do not re-enable import

- `USER_FILE_IMPORT_ENABLED` remains `false`, with rejection at the `importWorkbook()` API boundary before byte inspection or SheetJS invocation.
- XLSX remains **NOT ACCEPTED** because SheetJS parse-phase memory is still unbounded after Stage A. The recorded +505 MiB observation for a two-million-cell workbook is empirical and does not establish a universal memory bound.
- XLS remains **NOT ACCEPTED**: BIFF worksheet records and the SheetJS XLS parse-phase memory are not fully validated.
- Wider browser/OS evidence and an independent security review remain absent.
- The synthetic benchmark was rerun in CI on 2026-12-05 on the PR #14 candidate (run [47449686722](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47449686722)); artifact [15902500630](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47449686722/artifacts/15902500630) contains `docs/benchmark-results.md` and `bench/results.json`. Results: seed 20261203, generator 1.1.0, Node v24.22.3; 200 workbooks, 290 planted bugs, 0 findings on 50 clean workbooks, TP/FP/FN 101/0/0, 211/0/0, 64/0/0; no misses. Dense sheet 300,020 cells: model 335 ms, detectors 246 ms; corpus 194 ms. This remains a synthetic benchmark, not real-world accuracy or browser performance. Task 18.3 and benchmark freshness under task 26 are now evidenced.



## 12. Verification snapshot before PR #17 — 2026-12-05 (historical; superseded by section 13)

**Final main:** e681c71d66bb23800c399c4fb32d29f65b4e1475  
**Merged PRs:** #13 (K5 + CSV/fix-preview/evaluator hardening), #14 (documentation + benchmark in CI), #15 (offline replica generation + grid-outline E2E).

### 12.1 Exact-main verification

- CI [47451445783](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47451445783): success on exact final SHA; typecheck, **24/24 files and 530/530 unit/property tests**, synthetic benchmark, RR/PHE replica generation, production build, Network/CSP guard, **13/13 Playwright tests**, npm audit (**0 vulnerabilities**), and both evidence artifacts uploaded.
- GitHub Pages deployment [47451445937](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47451445937): success on exact final SHA.
- Public live-site check [47451539227](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47451539227): success on exact final SHA. Chromium smoke test passed against the published page.

### 12.2 Reproducible illustrative replica generation

CI executes npm run replicas using the same functions as the browser demo. It generates files only in the ephemeral runner directory, checks XLSX/CFB signatures and the CSV header, and prints size/SHA-256 evidence:

| Output | Bytes | SHA-256 |
|---|---:|---|
| RR illustrative XLSX | 10,470 | 4ef10c015a6cebcc1adb15a10791507b005bc25abda561eec5dbf4b30b9de6ed |
| PHE illustrative XLS | 6,807,552 | c2fe3cd6f2543a73ca2e917ab2863afc355e9273884590e5764cb1aa24340684 |
| PHE source CSV | 2,848,276 | d9bdcd77869ff04a10724f8591bdfe2241a40b8c828534e6f37425fb6f686c6f |

The PHE XLS generation uses the legacy 65,536-row BIFF8 format as an illustrative replica. This generated-file check validates output signatures and generation; it does not constitute acceptance of arbitrary user-supplied XLS files.

### 12.3 Benchmark and final product checks

- Seed 20261203, generator 1.1.0, Node v24.22.3; 200 synthetic workbooks, 290 planted bugs, 50 clean workbooks with zero findings; detector TP/FP/FN: Range Ghost 101/0/0, Imposter Cell 211/0/0, Truncation Wraith 64/0/0; dense sheet 300,020 cells: model 335 ms and detectors 246 ms; corpus 194 ms. This is synthetic accuracy/performance evidence on the CI runner, not real-world accuracy or browser performance.
- CSV parsing has explicit bounds: 50 MiB file, 250,000 rows, 256 columns per row, 2,000,000 fields and 1 MiB per field. Incomplete/blank keys produce a visible incomplete NOTE, not a false no-loss or CONFIRMED outcome.
- Fix preview remains bounded to 200 visible changes and discloses the full affected-change count and truncation.
- Range Ghost uses per-sheet aggregate and sibling indexes plus a cached data-block walk; the dense benchmark remains measured separately from browser latency.

### 12.4 Remaining acceptance boundaries

- USER_FILE_IMPORT_ENABLED remains false and is enforced at the importWorkbook() boundary before byte inspection or SheetJS invocation. Built-in generated replicas are a separate trusted in-app path.
- XLSX remains NOT ACCEPTED: SheetJS parse-phase memory is unbounded before Stage-B limits; the recorded +505 MiB observation for a two-million-cell workbook is empirical and does not establish a universal cap.
- XLS remains NOT ACCEPTED: BIFF worksheet cell records are not fully interpreted, and SheetJS XLS parse-phase memory has not been bounded.
- Cross-browser/OS evidence and an independent security review remain absent. No user-file import path is enabled.
- Task 25 remains open because the repository does not independently verify the submitted video's exact under-3-minute duration and all content requirements. The owner-reported submission/playback status is recorded separately.
- K4 remains pending for an actual Kiro CLI review session. A separate non-Kiro static review of commit abe7611 is recorded at docs/audits/numeric-boundary-review-2026-12-05.md; it does not satisfy K4.



## 13. Post-PR #17 final verification — 2026-12-05

**Application commit introduced by PR #17:** `a2d8b9b1fb612aed460d225aea5cb0d9e55e8e13` (the subsequent PR #18 only reconciled documentation; see section 14)  
**Merged PR:** [#17 — pre-SheetJS worksheet resource bounds and final evidence reconciliation](https://github.com/brah4614-Lab/EXORCELL/pull/17), merged 2026-12-05 00:56:50 UTC.  
**Deployment target:** [EXORCELL on GitHub Pages](https://brah4614-lab.github.io/EXORCELL/).

### 13.1 Exact-commit CI on final `main`

- GitHub Actions CI [47458012333](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458012333) succeeded on exact merge commit `a2d8b9b1fb612aed460d225aea5cb0d9e55e8e13`.
- Typecheck; **25/25 test files and 538/538 unit/property tests**; synthetic detector benchmark; generated RR/PHE illustrative replicas; production build; Network/CSP guard; worksheet-boundary memory probe; **16/16 Playwright tests**; and `npm audit` (**0 vulnerabilities**) all passed.
- CI artifacts: Playwright report [15906081106](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458012333/artifacts/15906081106) and synthetic detector benchmark [15906640199](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458012333/artifacts/15906640199).

### 13.2 Pre-SheetJS worksheet allocation evidence

The CI memory probe used a generated XLSX of 1,206,022 compressed bytes / 3,044,567 expanded bytes with **99,960 worksheet cell elements**, 60 rows and **983,100 dense-array address slots**. On the GitHub-hosted Linux runner with Node v24.22.3:

- Baseline RSS: **141 MiB**.
- Peak RSS: **208 MiB**.
- Peak above baseline: **67 MiB**.
- CI fail threshold: 384 MiB.

This is repeatable evidence for the tested Linux runner and the configured preflight boundary, not a universal upper bound for other browsers, allocators, operating systems or devices. The pre-SheetJS scanner rejects malformed/duplicate coordinates, reversed dimensions and over-budget XML/cell/dense-array shapes before SheetJS. SheetJS receives a defensive copy so the original validated input bytes remain unchanged.

### 13.3 Browser, deployment and live-site verification

- Playwright in CI passed **16/16**: 14 Chromium tests, one Firefox compatibility smoke and one WebKit compatibility smoke on the Linux runner (Chromium 159.0.8154.6, Firefox 159.0, WebKit 27.2).
- GitHub Pages deployment [47458012413](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458012413) succeeded on the same main SHA.
- Live-site smoke test [47458113770](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458113770) succeeded (**1/1**). It verified the published page responds, the worker becomes ready, RR/PHE replicas and the PHE CSV comparison work, the fix preview removes the finding, there are zero network requests after ready, and no CSP violations occur.

### 13.4 Reconciled owner and Kiro records

- The owner confirmed that the submitted video is correct, playable, under the required duration and compliant with the requested content checklist. Task 25 is therefore closed in the task plan by owner confirmation; the video was not edited, replaced or re-uploaded.
- K4 is complete as a real Kiro CLI V3 review session; its branch, reviewed commit, diagnostic results and exact-commit CI evidence are recorded in `docs/kiro-usage.md`. The old diagnostic `it.fails` branch was not merged into maintained tests.
- The Devpost submission remains owner-reported as submitted at 2026-12-05 00:58 Riyadh. The submitted entry/video were not altered by PR #17 or this final audit. The challenge URLs and their displayed link text were not changed; `docs/devpost-submission.md` was untouched.

### 13.5 Remaining release boundary — security acceptance only

- `USER_FILE_IMPORT_ENABLED=false` remains mandatory. The public app continues to expose only EXORCELL-generated in-browser illustrative replicas, not arbitrary user workbook import.
- XLSX pre-SheetJS shape and resource checks are materially stronger, and an empirical parse-phase measurement now exists at the configured preflight ceiling. This does **not** constitute independent security acceptance or a universal memory guarantee.
- XLS remains **NOT ACCEPTED**: BIFF worksheet cell records are not fully interpreted and SheetJS XLS parse-phase resource use is not bounded.
- Independent security review and broader cross-OS/device evidence remain outstanding. The Firefox/WebKit checks are Linux-browser-engine smoke tests, not Windows/macOS/mobile certification.
- Consequently, the only open top-level task group is task 5's final untrusted XLSX/XLS security acceptance. Its implementation subtasks 5.1, 5.2, 5.5 and 5.6 are implemented and tested, but no user-file import is enabled. Do not mark the security-acceptance gate complete or re-enable imports until those remaining criteria have been independently satisfied.


## 14. Latest repository-head verification after PR #18 — 2026-12-05

**Main at the time of PR #18:** `dc58da333bf426ba7ebaece5dceeaf49683c830` (historical snapshot; superseded by section 15)  
**Documentation reconciliation:** [PR #18](https://github.com/brah4614-Lab/EXORCELL/pull/18), merged 2026-12-05 01:02:54 UTC. It changes only `docs/audits/final-readiness-audit-2026-12-04.md`, `docs/k5-security-evidence.md`, `.kiro/specs/exorcell-mvp/tasks.md`, `README.md` and `docs/spec-changelog.md`; application code and runtime configuration remain the PR #17 release at `a2d8b9b1`.

### 14.1 Exact current-head CI

- CI [47458717233](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458717233) succeeded on exact current main SHA `dc58da333bf426ba7ebaece5d5ceeaf49683c830`.
- Typecheck, **25/25 test files and 538/538 unit/property tests**, synthetic benchmark, generated replicas, production build, Network/CSP guard, worksheet-boundary memory probe, **16/16 Playwright tests**, `npm audit` (**0 vulnerabilities**) and both evidence artifact uploads passed.
- The probe again used 99,960 cells / 983,100 dense slots. On Node v24.22.3/Linux: baseline RSS **138 MiB**, peak RSS **206 MiB**, delta **+68 MiB**. This is a measurement for this runner, not a universal memory guarantee.

### 14.2 Current-head deployment and public smoke test

- GitHub Pages deployment [47458717243](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458717243) succeeded on exact SHA `dc58da333bf426ba7ebaece5d5ceeaf49683c830`.
- Public live-site check [47458817241](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458817241) succeeded (**1/1**). The published build loaded, the worker and replica flow worked, and the post-ready zero-network/CSP checks passed.

### 14.3 Submission and ownership preservation

- The SHA-256 Git blob identity of `docs/devpost-submission.md` remains `7450e3654796d8e0744dcd7a085a62b768f27ee0` on `main` and on the reconciliation branch. No edit was made to the submission file, challenge URLs, displayed link text, submitted entry or video.
- K4 is documented complete in `docs/kiro-usage.md`; task 25 is closed from the owner's explicit video confirmation. Neither was reopened by PR #18.

### 14.4 Final project status

- The application code is merged, built, deployed and live-checked. The maintained task checklist has **71 completed items and one open top-level task group**: task 5's final untrusted XLSX/XLS security acceptance.
- `USER_FILE_IMPORT_ENABLED=false` remains the deliberate fail-closed setting. XLSX resource preflight is stronger and empirically measured, but the project is not authorized to claim arbitrary user-workbook import support. XLS/BIFF worksheet record validation, XLS parse-resource limits, independent security review and broader OS/device evidence remain outstanding.
- Therefore the submission/demo deliverable is complete and deployed; final security acceptance of arbitrary workbook import is not complete. Do not enable user-file XLSX/XLS import before the remaining evidence is independently reviewed and accepted.



## 15. Latest main verification after PR #20 — 2026-12-05

**Current `main`:** `71a223777b2bf1b71aeba1c5fb1a53fc686fb2e6`
**Workflow-maintenance PR:** [#20 — pin GitHub Actions to current Node 24 releases](https://github.com/brah4614-Lab/EXORCELL/pull/20), merged 2026-12-05 01:16:51 UTC. This PR changes CI/Pages/live-check workflow dependencies only; it does not change application code or user-facing content.

### 15.1 Exact-main CI

- CI [47460286747](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460286747) succeeded on exact main SHA `71a223777b2bf1b71aeba1c5fb1a53fc686fb2e6`.
- Typecheck; **25/25 test files / 538/538 unit and property tests**; synthetic benchmark; generated illustrative replicas; production build; Network/CSP guard; worksheet-boundary memory probe; **16/16 Playwright tests**; `npm audit` (**0 vulnerabilities**); and both evidence artifacts all passed.
- The memory probe again used 99,960 cell elements / 983,100 dense slots. Node v24.22.3 on GitHub-hosted Linux: baseline RSS **140 MiB**, peak RSS **212 MiB**, delta **+73 MiB**; CI fail threshold **384 MiB**. This is an empirical run-specific measurement, not a universal bound.
- The job log contains no Node.js 20 deprecation warning and no warning that an action was forced to run on Node 24.

### 15.2 Pages and public site

- GitHub Pages deployment [47460286843](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460286843) succeeded on exact SHA `71a223777b2bf1b71aeba1c5fb1a53fc686fb2e6`.
- Post-deployment live-site check [47460371223](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460371223) succeeded (**1/1**). The production page, worker and built-in replica analysis were verified, with zero network requests after readiness and no CSP violations.

### 15.3 Actions/runtime maintenance

The workflows now pin signed action releases to full commit SHAs: checkout v7.0.1, setup-node v7.1.0, upload-artifact v7.0.0, upload-pages-artifact v5.0.0 and deploy-pages v5.0.1. setup-node explicitly selects Node 24 and disables automatic package-manager caching. The same pins are used in CI, Pages and live-site checks. The PR #20 head passed CI twice and a live-site check before merge; the exact merged main commit passed CI, Pages deployment and post-deployment Live Check.

### 15.4 Final status and remaining security boundary

- Current repository head is `71a223777b2bf1b71aeba1c5fb1a53fc686fb2e6`. PRs #17–#20 are merged; the repository has no open PRs or open Issues.
- The task checklist remains **71/72 complete**, with task 5 as the only open top-level task group: final security acceptance for untrusted XLSX/XLS file import.
- `USER_FILE_IMPORT_ENABLED=false` remains deliberate and unchanged. The in-browser, EXORCELL-generated illustrative replicas remain available; arbitrary user workbooks are not accepted.
- Remaining requirements before any import re-enable: independent security review; full BIFF worksheet-record and XLS parse-resource validation; broader OS/device evidence; explicit owner acceptance. The latest passing CI or successful Pages deployment does not replace these.
- The submitted video remains closed by the owner's confirmation. `docs/devpost-submission.md`, the submitted entry, challenge URLs and displayed link titles remain unchanged.
