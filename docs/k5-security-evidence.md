# K5 — XLSX/XLS security acceptance evidence

Date: 2026-12-04. Branch: `security/k5-ooxml-semantic-validation-20261204`, started from `main` at `a70dbce7160d30e09c7b214dbc1a3948a162604f` (main had not advanced).
The opening baseline below records the original 1.0.0 state: `USER_FILE_IMPORT_ENABLED=false` on `main`. PR #23's isolated 1.1.0 candidate changes that flag to `true`; see §23. Built-in replicas continue to use the separate internal `trustedInAppReplica` path.

## Decision

**Current-state note (2026-12-07):** This opening decision table and §§1–22 describe the import-disabled 1.0.0 baseline and earlier internal K5 review snapshots. `main` remains 1.0.0 with `USER_FILE_IMPORT_ENABLED=false`. PR #23 carries a separate 1.1.0 candidate that enables local XLSX/XLS imports; its current scope, test evidence and remaining acceptance gates are documented in §23, which supersedes earlier release-state descriptions. The 1.1.0 candidate is not deployed.

| Format | Decision | Deciding reasons |
|---|---|---|
| XLSX | **NOT ACCEPTED** | Pre-SheetJS XML/cell/dense-slot limits, a content-type/relationship package boundary (§12.1) and hyperlink/merge range budgets (§12.3) are implemented with empirical Linux/Node measurements. Memory is not a formal cross-runtime bound, no browser memory measurement was possible for this pass, and the remediation has not yet been independently re-reviewed. |
| XLS | **NOT ACCEPTED** | CFB, property-set (§12.2) and BIFF preflight are implemented, including the loop-driving records found in §12.4; however, the BIFF scan is not a complete semantic parser of every SheetJS record parser, cross-runtime evidence is incomplete, and the remediation has not yet been independently re-reviewed. |

For the 1.0.0 baseline described in this table, acceptance of one format did not enable the other; neither was enabled.

## 1. OOXML semantic validation (`src/io/ooxml.ts`, `src/io/xml.ts`)

Parser: `saxes` 6.0.0 (ISC), pinned; rationale, license, maintenance status in `docs/dependencies.md`. No regular expression reads XML. Any DOCTYPE is rejected; the five predefined entities and numeric references are the only ones ever resolved. Limits: 1 Mi characters, depth 64, 100,000 elements, 64 attributes per element.

Runs only after every entry passed Stage A (`classifyXlsx` is called with the `StageAResult`). Checks:

- `_rels/.rels`: exactly one OfficeDocument relationship, Internal, resolving to `xl/workbook.xml` (the only location the spec supports; any other target is rejected as unsupported). Duplicate IDs, missing `Id`/`Type`/`Target`, bad `TargetMode`, wrong root or namespace are rejected.
- `[Content_Types].xml`: root and namespace, duplicate Default/Override (case-insensitive), unsafe `PartName`; the workbook part must have a workbook main content type.
- `xl/workbook.xml`: root `workbook` in the Transitional or Strict SpreadsheetML namespace; one `<sheets>`; each `<sheet>` needs `name`, numeric `sheetId` and exactly one `r:id` in a relationships namespace. Duplicate names (case-insensitive), `sheetId`, `r:id` and shared parts are rejected. More than 50 sheets is a Stage-A `sheets` limit.
- `xl/_rels/workbook.xml.rels`: each sheet `r:id` must exist, have a worksheet/chartsheet/dialogsheet relationship type of the same variant, be Internal, resolve to an existing regular entry and carry the matching content type.
- Variant consistency: the OfficeDocument relationship type, the workbook namespace, the `r:` attribute namespace and the sheet relationship types must all be Transitional or all Strict; otherwise "contradictory OOXML namespaces".
- External targets: only a `…/hyperlink` relationship may be External; any other External relationship in these two parts is rejected (an external hyperlink is accepted and tested).
- Every Internal target in these two parts must exist (dangling is rejected).
- Target resolution (`resolveInternalTarget`): no empty target, no scheme or `//host`, no backslash, query, fragment or control character, per-segment percent-decoding that rejects encoded `/`, `\`, `.`/`..`, no empty segment, `..` may not leave the package root, lookup uses the same NFC/case-fold normalization as Stage A.

Stage A (`src/io/guards.ts`): `_rels/.rels` joined the retained manifest set (now four parts). Per part 1 MiB (an oversized manifest is `InvalidArchive`, no longer silently dropped), aggregate 4 MiB (`MANIFEST_TOTAL_MAX`). Each part is written in place into one buffer of exactly the declared size (no chunk list, no concatenation copy) and decoded with a fatal UTF-8 decoder.

Tests: `tests/io/ooxml.test.ts` (69 cases), including 16 unsafe-target strings in each of the two rels parts, Strict and Transitional, prefixed namespaces, DOCTYPE with entity expansion and XXE, undefined entity, duplicate attribute, depth/element/attribute/size limits, non-UTF-8, over-1-MiB manifests; every rejection asserts SheetJS call count 0.

## 2. Cancellation during one decompression stream

`StageAOptions.signal` is read for every inflated chunk inside the `WritableStream.write`, is passed to zip.js `getData`, and is also checked before the preflight, before `getEntries` and between entries. An abort yields the new typed `ImportCancelled` (`kind: 'cancelled'`, part of `ImportError`), never `InvalidArchive`. A signal that is aborted with a custom reason is still `ImportCancelled`.

`tests/io/cancellation.test.ts`: a 64 MB single entry is aborted after 1 MB of output; the test asserts `ImportCancelled` and that output stopped below 9 MB of the 64 MB entry; through `importWorkbook` with a deterministic counting signal it also asserts that SheetJS was never called and that the signal was read fewer than 60 times, against more than 200 reads for an uncancelled run. Genuine corruption without an abort stays `InvalidArchive`.

Scope note: in the shipped app, the Cancel button terminates and recreates the worker (unchanged); the worker does not pass an `AbortSignal` to `importWorkbook`. The signal path is therefore proven at the library level, not wired into the UI.

## 3. Worst-case memory evidence

### Method

- Fixtures (`scripts/k5/memFixtures.ts`, deterministic): S0 tiny valid; S1 largest accepted file, 26,089,072 bytes (limit 26,214,400) of stored incompressible data plus four 1 MiB manifests; S2 one 200 MiB entry of zeros (205,363 bytes), total exactly the 209,715,200-byte actual-size cap; S3 23,601,012-byte file that expands to exactly the 200 MiB cap (9:1, nine entries); S4 header declares 1 MiB, entry inflates to 300 MiB (must stop early); S5 four manifests at 1 MiB each.
- Pipeline measured: `stageA` + `classifyXlsx` (including XML parsing), with the input held as one `Uint8Array` like a `File` read.
- Node (`scripts/k5/measureMemory.ts`): Node v24.22.2, linux/x64, `worker_threads` Worker, fresh process per fixture, peak = process `VmHWM` from `/proc` (no sampling gap), baseline = RSS after the input is loaded.
- Chromium (`scripts/k5/measureChromium.ts`): Playwright Chromium headless shell 159.0.8154.6, linux/x64, the Vite-built Stage A in a dedicated Worker, input fetched into one `ArrayBuffer`; memory = sum of `/proc` RSS of all Chromium processes of the run, sampled every 20 ms; baseline measured 1.5 s after load. Command: `node scripts/k5/memFixtures.ts /tmp/k5mem && node scripts/k5/measureChromium.ts /tmp/k5mem`.
- Environment: GitHub Codespace, 2 vCPU, 7.9 GB RAM, no swap.

### Finding that changed the code

zip.js feeds the browser-native `DecompressionStream` one compressed chunk at a time, and one chunk can expand about 1032 times before back-pressure applies. With the default 256 KiB chunk, Chromium peaked at +359 MiB for the 200 MiB zero entry (S2) and +267 MiB for the lying-header bomb (S4), although the bomb is rejected after 1 MiB. `configure({ chunkSize })` showed a clear dependence (S2 / S4 peak over baseline, MiB): 262144 → 359 / 267; 65536 → 202 / 73; 16384 → 111 / 19; 4096 → 81 / 0 (S3 and run time got worse at 4096). Production now sets `INFLATE_CHUNK_BYTES = 16 * 1024` in `src/io/guards.ts`.

### Results with the production setting (peak above baseline, MiB)

| Fixture | File bytes | Chromium run 1 | Chromium run 2 | Node worker | Retained after Stage A |
|---|---|---|---|---|---|
| S0 tiny | 1,408 | 5.5 | 5.1 | 4.3 | 1,431 B |
| S1 max file 25 MB + 4 MiB manifests | 26,089,072 | 63.2 | 66.6 | 10.8 | 4,194,304 B |
| S2 200 MiB zeros | 205,363 | 114.6 | 108.8 | 37.0 | 1,431 B |
| S3 23.6 MB → 200 MiB | 23,601,012 | 100.9 | 108.9 | 12.7 | 1,431 B |
| S4 lying header 300 MiB | 307,267 | 16.8 | 13.5 | 4.0 | rejected |
| S5 four 1 MiB manifests | 5,634 | 22.4 | 22.1 | 19.4 | 4,194,304 B |

Reading: the retained payload is exactly the manifests (at most 4 MiB), nothing accumulates across 200 MiB of output, and the observed worst case in Chromium is about +115 MiB over baseline (S2), which includes input, inflate chunks and not-yet-collected garbage. Chromium's absolute RSS sum (about 630 to 790 MiB) is dominated by browser overhead and double-counts shared pages; only the deltas are meaningful.

### Not established

- Single environment: one Chromium version on Linux, plus Node. No Firefox, Safari, mobile or low-memory device. Peak includes GC timing, so it varies (two Chromium runs differ by up to 8 MiB).
- **SheetJS parse phase is unbounded by Stage A and measured only once.** `scripts/k5/sheetjsPhase.ts`: an 18,058,707-byte XLSX with exactly 2,000,000 numeric cells (72,081,389 bytes of XML) needed +505 MiB over baseline (peak RSS 677 MiB) in Node. The Stage-B limits (50 sheets, 2,000,000 non-empty cells) are checked after SheetJS has already allocated, and Stage A allows up to 200 MiB of XML, which by linear extrapolation (about 0.25 KiB per cell, not measured) would be well above 1 GiB. This is the reason XLSX stays NOT ACCEPTED. No XLS equivalent was measured.
- Stage A's own peak is not a proven theoretical bound; the evidence is empirical for the fixtures above.

## 4. Initial-load network audit (`tests/e2e/initialLoad.spec.ts`)

The recorder is attached to the browser context before navigation and runs through worker-ready plus 1.5 s. Observed requests (production build served by `vite preview`):

1. `GET /` (document, 200)
2. `GET /assets/index-DCL1vOzB.js` (script, 200)
3. `GET /assets/index-Cj-5oAI6.css` (stylesheet, 200)
4. `blob:` worker script created by our own bundle (the only worker; URL starts with `blob:`)

The test asserts: same-origin only; the set of paths equals `/` plus the assets referenced by `dist/index.html`, each present in `dist/assets`; no `.wasm` URL or WASM content type; no URL containing `worker`; only document/script/stylesheet resource types (no fetch, XHR, WebSocket, beacon); all responses 200; zero CSP violations. A control test proves the method sees requests issued from a Worker. The existing post-ready tests pass unchanged, and a new test confirms zero requests across a replica analysis. The CSP was not touched (`scripts/kiro-hooks/check-network-csp.sh` passes).

The network guard script flags literal `http(s)://` strings in `src/`. XML namespace identifiers are opaque names, so `ooxml.ts` and `xml.ts` assemble them from parts (`scheme + '://' + rest`). The guard was not edited. These strings are compared, never fetched.

Correction (see section 9): this paragraph originally said zip.js falls back to a WASM inflater without `DecompressionStream` and would fail closed under the CSP. That was not tested and was wrong for the native core entry point in use: it falls back to a bundled pure-JS inflater, makes no request, and the import succeeded. Stage A now rejects that case explicitly.

## 5. Adversarial test accuracy

- `stageAFallthrough.test.ts`: the old stride-based truncation test is now named `SAMPLED …`; a new test truncates the small valid package at **every** offset (0 to length−1) and also asserts the untruncated fixture passes. The 400-run mutation check is labelled a seeded regression sample (seed 20261204), not coverage.
- Existing ZIP/Stage-A cases in `guards.test.ts` were kept; the genuine gaps filled were the semantic cases above and mid-stream cancellation.

## 6. Legacy XLS (CFB/BIFF) — independent acceptance review

`src/io/cfb.ts` was rewritten, `src/io/biff.ts` added. It now proves, before SheetJS: header consistency (byte order, version 3 with 512-byte or 4 with 4096-byte sectors, mini sector size, cutoff, directory sector count); FAT/DIFAT (DIFAT count derived from FAT count, every FAT/DIFAT sector self-marks and is claimed once, chain ends); a directory tree reachable from the root with no cycles, shared nodes, unreachable entries or second root; name length and NUL termination; **one** Workbook/Book entry in the whole directory (SheetJS's lookup is case-insensitive and also matches nested or free entries, so any duplicate is rejected as ambiguous), it must be a stream and a direct child of the root; every stream's FAT or mini-FAT chain in bounds, acyclic, exactly as long as its size and never overlapping another chain, the directory, the FAT, the mini FAT or the mini-stream container; mini FAT count and mini-stream size; then a BOF (workbook globals, BIFF5 or BIFF8) and a well-framed record walk to the globals EOF (record length ≤ 8224, no overrun, no nested BOF). BIFF2 to BIFF4 inside a CFB is now rejected as unsupported (it was previously accepted).

`tests/io/cfb.test.ts` (32 cases) uses a new general CFB builder (`tests/io/cfbBuilder.ts`: v3/v4, mini and regular streams, multi-sector FAT, DIFAT) and edits exact fields. It covers the list in the task, every truncation offset of a small container, a seeded 900-run corruption sample and the SheetJS hand-off (zero calls on every rejection). Real SheetJS-written BIFF8 and BIFF5 files and the 65,536-row PHE replica pass the validator.

Why still NOT ACCEPTED (as of the first K5 commit; section 9 supersedes the validation gaps): BIFF is not checked after the globals substream; the red-black ordering of directory siblings and the free-sector bookkeeping are not validated; the SheetJS BIFF parse-phase memory is unmeasured; no independent review.

## 7. Test results

Local (Codespace), exact: `npm run typecheck` pass; `npm test`: 22 of 23 files and 502 of 505 tests passed, with the recurring unhandled error "Worker exited unexpectedly with signal SIGTERM during started state while running test file …/tests/io/sheetjs.test.ts" (4 tests in that file; cause still unknown, not labelled OOM and not counted as a pass). `npx vitest run tests/io/sheetjs.test.ts --pool=threads` passed 4 of 4 (including the PHE XLS replica through the new validator); the default fork pool on that file alone passed once and was SIGTERMed once. `npm run build` pass; `check-network-csp.sh` PASS; `npm run test:e2e` 13 of 13; `npm audit --audit-level=moderate` 0 vulnerabilities.

Remote CI: GitHub Actions run 47381051422 on commit `ff8d0417d53fbe78900d1d3fca2bebc660638bfc`: success; unit tests 23/23 files and 505/505 tests (no SIGTERM on the runner), Playwright 13/13, network/CSP guard PASS, audit success. A green run is not a security acceptance.

## 8. Remaining blockers

1. SheetJS parse-phase memory for XLSX and XLS (post-hoc Stage B cannot prevent allocation).
2. BIFF validation depth, directory ordering and free-sector checks for XLS.
3. Memory evidence from one browser/OS only.
4. Cancellation is not wired from the worker to `importWorkbook` (the app terminates the worker instead).
5. zip.js behaviour without `DecompressionStream`.
6. Independent security review and explicit owner approval (required before any re-enable).

## 9. Focused remediation pass (2026-12-04, same branch)

Each item below is reported on its own. `USER_FILE_IMPORT_ENABLED` is still `false`; XLSX and XLS are still NOT ACCEPTED.

### 9.1 CFB directory and FAT checks (`src/io/cfb.ts`): implemented and tested
- Color flag read for every allocated entry; values other than 0 (red) and 1 (black) are rejected.
- The root of each sibling tree (the child of every storage and of the root entry) must be black; a red node with a red parent is rejected. No black-height rule is applied (MS-CFB does not state one).
- Sibling order and uniqueness use the MS-CFB 2.6.4 rule: stored name length first, then per-UTF-16-unit simple uppercase. Bounds are carried down each tree (every node must lie strictly between its ancestors), so a duplicate anywhere in a sibling tree is rejected, not only a duplicate parent/child pair. The simple uppercase is approximated with `toUpperCase()` per code unit and keeps the character when the full mapping expands to several characters (for example U+00DF). A few characters whose simple mapping differs from that approximation are not distinguished.
- Each allocated entry belongs to exactly one tree: this was already enforced by the reachability walk (shared node, cycle, unreachable); a cross-storage sharing test was added.
- Free-sector bookkeeping: a sector no chain claims, and every FAT slot past the last physical sector, must be FREESECT. **Documented deviation:** `ENDOFCHAIN` is also tolerated in those slots, because SheetJS's own XLS writer (the source of the PHE replica) fills unused slots with `ENDOFCHAIN`; a strict check rejected that replica. A slot nothing points at cannot join a followed chain. Any sector number, `FATSECT` or `DIFSECT` there is rejected. The mini FAT's unused slots are not checked.
- Existing fixtures: the test builder now places siblings in a real name-ordered tree (before, it chained siblings by index, which MS-CFB ordering forbids). One existing assertion changed its mutated field from `right` to `left` for the same reason (`1.R=NOSTREAM` became `1.L=NOSTREAM`); its expectation (`unreachable`) is unchanged.
- Verified with real files: a 6.8 MB SheetJS-written BIFF8 (PHE replica), a two-sheet BIFF8 and a BIFF5 file all pass the validator.

### 9.2 BIFF sheet references (`src/io/biff.ts`): implemented and tested
- The globals record walk now parses every BoundSheet record (0x0085, BIFF8 and BIFF5 layouts): record length must equal the name layout exactly; `cch` 1 to 31; BIFF8 string flags; hidden state at most 2; forbidden name characters (NUL, 0x03, `: \ * ? / [ ]`) and a leading or trailing apostrophe; case-insensitive uniqueness; at least one BoundSheet.
- `lbPlyPos` must be unique, at or after the end of the globals and inside the stream, and must point at a BOF whose type matches the BoundSheet type (worksheet 0x10, chart 0x20), whose version equals the workbook's and whose length equals the globals BOF's. The substream is then walked record by record (nested BOF/EOF pairs, for example an embedded chart, are allowed) to its closing EOF inside the stream. Substream ranges must not overlap.
- Macro (1) and VBA (6) sheet types are rejected as unsupported; other types are invalid. No worksheet cell records are read.
- Test fixtures: `biff8Globals()` now includes a BoundSheet and `workbookStream()` includes one sheet substream. `importWorkbook.test.ts` builds its accepted fixtures with `biffWorkbook()`.
- Note: the MS-XLS dialog-sheet case (worksheet type with `fDialog`) is not distinguished; both share BOF type 0x10 and no WsBool record is read.

### 9.3 OOXML `sheetId` (`src/io/ooxml.ts`): implemented and tested
`sheetId` must be an `xsd:unsignedInt` (0 to 4,294,967,295; optional sign and leading zeros accepted as in the XSD lexical space, `-0` equals 0, other negatives rejected). Uniqueness compares the canonical numeric value, so `1`, `0001` and `+1` collide. Boundary and duplicate-representation tests were added.

### 9.4 `DecompressionStream` unavailable (`src/io/guards.ts`): implemented and tested
Test first: with `DecompressionStream` removed, Stage A **accepted** a deflated package through zip.js's bundled pure-JS inflater (zero `fetch` calls). So the earlier "WASM, blocked by CSP, fails closed" statement was wrong, and the real exposure was an unmeasured inflate path: the 16 KiB chunk measurements apply to the native stream only. Fix: when any entry is deflated, Stage A requires a working `new DecompressionStream('deflate-raw')` before zip.js runs; otherwise it throws `UnsupportedFile` ("This browser cannot safely unpack compressed workbook files ..."). The test covers both an absent and a throwing constructor, asserts zero SheetJS calls and zero `fetch` calls, and that the guard is restored afterwards. No WASM or fallback was added; CSP and network guard untouched. Not exercised in a real browser without `DecompressionStream` (none available here).

### 9.5 Memory: not resolved, NOT ACCEPTED retained
The exact unresolved issue: SheetJS (`XLSX.read`) allocates the whole workbook structure (all sheets and cells) before the Stage-B limits (50 sheets, 2,000,000 non-empty cells) are applied, so Stage B cannot prevent the allocation. Measured once: 2,000,000 numeric cells in an 18 MB XLSX needed +505 MiB over baseline in Node; Stage A permits up to 200 MiB of XML. No XLS parse-phase measurement exists. No small deterministic pre-SheetJS bound was found within the current architecture (it would need a second XML or BIFF cell counter, which was excluded). The Stage-A measurements in section 3 are not a memory guarantee for the import as a whole. Environment limitation unchanged: one Chromium version and Node on Linux; no multi-browser matrix was added.

### 9.6 Verification of this pass
Local, changed code only: `npx vitest run tests/io` (7 files): 171 passed of 174, the three missing being `tests/io/sheetjs.test.ts`, which again ended with the known SIGTERM worker exit (not counted as a pass, cause still unknown). `cfb.test.ts` 47 tests (32 original plus 15 new), `ooxml.test.ts` 70, `stageAFallthrough.test.ts` with the new `DecompressionStream` test. Real SheetJS-written BIFF8/BIFF5/PHE files were validated in a throwaway test (not committed). `npm run typecheck` pass, `npm run build` pass, network/CSP guard PASS. Remote CI: GitHub Actions run 47430595119 on commit `2564fc5` (the code commit), success: typecheck, unit/property tests 23/23 files and 522/522 tests (no SIGTERM on the runner), production build, network/CSP guard PASS, Playwright E2E, dependency audit (0 vulnerabilities). A green run is not a security acceptance. The next commit changes only a source comment and documentation.

### 9.7 Blockers after this pass
1. SheetJS parse-phase memory for XLSX and XLS (9.5).
2. BIFF is validated to sheet references only; worksheet substream contents are not interpreted.
3. Memory and compatibility evidence from one browser/OS only; `DecompressionStream`-less browsers untested.
4. Independent security review and explicit owner approval.
(Directory ordering and free-sector checks, `sheetId` range and the `DecompressionStream` fallback are no longer blockers; cancellation wiring is out of scope because the app cancels by terminating the worker.)


## 10. Pre-SheetJS worksheet allocation preflight — 2026-12-05

**Implementation branch:** `fix/security-preflight-and-final-audit-20261205`. **Release gate:** `USER_FILE_IMPORT_ENABLED=false` throughout; no user-file import was enabled.

- Added `src/io/sheetBudget.ts`, integrated into the existing sequential Stage-A inflate stream. It scans only normalized worksheet paths under `xl/worksheets/`; relevant sharedStrings/styles parts are size-bounded without interpreting unrelated OOXML metadata as worksheets.
- Worksheet XML is decoded as fatal UTF-8 and parsed incrementally in bounded 8 KiB text slices. The scanner rejects malformed XML, DTDs, excessive nesting/elements, duplicate or malformed cell coordinates, cell/row mismatches, and coordinates outside the conservative row/column limits.
- Pre-SheetJS caps: 8 MiB per worksheet/sharedStrings/styles XML part; 32 MiB aggregate across those parts; 100,000 worksheet cell elements; row index 100,000; 16,384 columns; and 1,000,000 dense-array address slots across worksheets. Declared worksheet dimensions are included in the dense-slot ceiling.
- Any scanner failure is preserved as its typed `LimitExceeded` or `InvalidArchive` result through the zip.js stream wrapper. Tests verify that each over-budget or malformed worksheet does not call SheetJS. The cancellation test uses a non-OOXML synthetic ZIP entry so it continues to exercise mid-stream abort behavior independently of XML-part limits.
- `importWorkbook()` now passes a defensive byte copy to SheetJS, ensuring SheetJS cannot mutate the original bytes that Stage A validated and that are hashed into the model. The real SheetJS round-trip test compares the entire original input buffer after parsing.
- New tests: `tests/io/sheetBudget.test.ts` (8); updated minimal OOXML fixtures and cancellation fixture names. Full-suite evidence is reported against the exact PR head in the follow-up CI record.

**Acceptance boundary:** this is a stronger pre-parser resource gate, not independent security acceptance. XLSX and XLS remain **NOT ACCEPTED** and user-file import remains disabled. BIFF worksheet records and XLS parse-phase resources, broader OS/device testing and independent security review are still open. A CI memory probe is being added at the preflight ceiling; any observed peak is specific to the tested CI environment and must not be treated as a universal memory guarantee.


### 10.1 Exact CI evidence — 2026-12-05

GitHub Actions run [47457357679](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47457357679) succeeded on implementation commit `86d961cd4e5ca6d7dd25238f3da06dba9f85e42f`:

- TypeScript/typecheck, **25/25 test files and 537/537 unit/property tests**, synthetic benchmark, generated replica validation, production build, Network/CSP guard and `npm audit` (**0 vulnerabilities**) all passed.
- The memory probe generated a 1,206,022-byte XLSX (3,044,567 bytes expanded) with **99,960 worksheet cell elements**, 60 rows and **983,100 dense-array address slots**. Stage A admitted it below the explicit preflight ceilings, then SheetJS parsed the defensive copy.
- Environment: GitHub-hosted Linux runner, Node **v24.22.3**. Measured process baseline RSS **141 MiB**, peak RSS **211 MiB**, peak-over-baseline **70 MiB**. The probe's fail threshold was 384 MiB. This is one reproducible measurement at the configured preflight ceiling on one Linux CI environment, not a guarantee for every memory allocator, browser, OS or device.
- Playwright: **16/16 passed** — 14 Chromium production-preview tests, one Firefox compatibility smoke test and one WebKit compatibility smoke test. Installed engines: Chromium **159.0.8154.6**, Firefox **159.0**, WebKit **27.2**. This is three-engine coverage on Linux, not Windows/macOS/iOS/Android certification.

**Updated K5 disposition:** worksheet shape and the dense-array extent are now capped before SheetJS, and a boundary measurement is recorded. The parse-phase result remains empirical, not a formal upper bound on every environment. The remaining XLS/BIFF worksheet-content and SheetJS XLS parse-resource gates, cross-OS/device evidence and independent security review are still open. Therefore XLSX and XLS remain **NOT ACCEPTED** and `USER_FILE_IMPORT_ENABLED=false` remains mandatory.


### 10.2 Exact merged-main evidence — PR #17, 2026-12-05

The pre-SheetJS worksheet resource gate was merged in PR [#17](https://github.com/brah4614-Lab/EXORCELL/pull/17) as `a2d8b9b1fb612aed460d225aea5cb0d9e55e8e13`. Exact-main CI [47458012333](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458012333) succeeded:

- **25/25 test files; 538/538 unit/property tests** (snapshot at the PR #17 merge; the current branch count is recorded in §12.10). The additional eighth `sheetBudget.test.ts` case rejects reversed worksheet dimensions before SheetJS.
- Typecheck, synthetic benchmark, generated replicas, production build, Network/CSP guard, `npm audit` (**0 vulnerabilities**) and evidence uploads all passed.
- Boundary probe: 99,960 cells / 983,100 dense slots; Node v24.22.3 Linux; baseline 141 MiB, peak 208 MiB, delta **+67 MiB** (384 MiB fail threshold).
- Playwright **16/16**: 14 Chromium tests, one Firefox smoke and one WebKit smoke on Linux.
- GitHub Pages deployment [47458012413](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458012413) and public live-site check [47458113770](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458113770) both succeeded on the exact same main SHA.

This evidence strengthens the pre-parser resource boundary; it does not alter the K5 decision. User-supplied XLSX/XLS import remains disabled pending independent security review, full BIFF worksheet/XLS parse-resource acceptance and broader OS/device evidence.


### 10.3 Latest repository-head verification after PR #18 — 2026-12-05

PR #18 updated documentation only; the application behavior remains the PR #17 release. Latest exact-main CI [47458717233](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458717233) passed **25 files / 538 tests**, **16/16** browser tests, and `npm audit` with **0 vulnerabilities**. The same boundary probe recorded 99,960 cells / 983,100 dense slots, baseline RSS 138 MiB, peak 206 MiB, and **+68 MiB** on Node v24.22.3/Linux. Latest Pages deployment [47458717243](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458717243) and live-site check [47458817241](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47458817241) also passed on exact main SHA `dc58da333bf426ba7ebaece5d5ceeaf49683c830`. This new CI run reconfirms the implementation; it does not change the XLSX/XLS security acceptance boundary.


### 10.4 Latest exact-main verification after PR #20 — 2026-12-05

PR #20 modernized workflow action dependencies only. Exact-main CI [47460286747](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460286747) succeeded on `71a223777b2bf1b71aeba1c5fb1a53fc686fb2e6`: **25/25 files / 538/538 tests**, **16/16 Playwright tests**, zero npm audit vulnerabilities, build/CSP and evidence uploads all passed. The pre-SheetJS boundary probe again processed 99,960 cells / 983,100 dense slots with baseline RSS 140 MiB, peak 212 MiB and **+73 MiB** on Linux Node v24.22.3 (CI fail threshold 384 MiB). The measured delta varies by run and is not a universal guarantee. GitHub Pages deployment [47460286843](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460286843) and post-deployment public live-site check [47460371223](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47460371223) both passed on the exact same main SHA. Neither this evidence nor workflow modernization completes independent XLSX/XLS security acceptance; user-file import remains disabled.


## 11. Post-H2 and legacy-XLS remediation — 2026-12-05 (branch-only; not yet merged)

**Implementation branch:** `fix/security-ooxml-parser-parity-20261205`. **Latest application/security implementation head:** `b3c1dcdf3e554b6d7924c25f0b78c4d223ff2bde`. Exact-head push [47485857686](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47485857686) and PR [47485862106](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47485862106) validations both succeeded. This head sets XLS preflight limits to 262,144 cell records, 335,536 row/dense metadata slots and 350,000 BIFF records; `USER_FILE_IMPORT_ENABLED=false` remained unchanged throughout.

### 11.1 SheetJS OOXML tokenization differential (H2): closed in code and regression-tested
- src/io/sheetBudget.ts validated package parts whose names end in .xml, .rels or .vml through a streaming, fatal-UTF-8 saxes parser before SheetJS, rather than scanning only worksheet XML. **Superseded (§12.1):** the independent audit (finding N1) showed that SheetJS also selects parts by content type and by relationship, whatever their extension, so this extension-based selection was not complete coverage.
- XML comments, CDATA sections, processing instructions, DTDs, malformed XML and invalid UTF-8 are rejected. Per-part and aggregate XML element counts, depth and attribute counts are bounded. Worksheet cells, row/column coordinates, duplicate references, declared dimensions and dense-array extents remain preflighted before SheetJS.
- src/io/ooxml.ts requires unambiguous, canonical content-type and relationship mappings for the workbook, sheets, sharedStrings and styles. It rejects alternate/duplicate overrides, orphan sheet parts, noncanonical worksheet locations, mismatched relationships, and foreign-namespace workbook `<sheets>`/`<sheet>` tokens that could otherwise be ignored by the validator but read by SheetJS.
- Regression tests reproduce all three reported H2 payload classes with the actual SheetJS import adapter and assert zero SheetJS calls on rejection. Worksheet structural tags (`worksheet`, `dimension`, `sheetData`, `row`, `c`) and workbook sheet-selection tags (`sheets`, `sheet`) are constrained to their validated SpreadsheetML hierarchy and namespace; misplaced/foreign tags are rejected before SheetJS, while valid prefix-qualified tags remain supported. Relationship and content-type records must be empty elements, preventing nested relationship/override tokens from being visible to SheetJS but ignored by the validator. Additional tests cover comments/CDATA/PI in workbook, relationships, theme and VML parts; alternate workbook/sharedStrings overrides; orphan overrides and noncanonical paths.

### 11.2 Legacy XLS/BIFF worksheet allocation preflight: implemented and bounded
- src/io/biff.ts walks the complete workbook-global and sheet substreams before SheetJS. It verifies BIFF5/BIFF8 BOF version/length, sheet offsets/types and non-overlapping substreams; parses worksheet cell records (including MULRK/MULBLANK), ROW, DIMENSIONS, ARRAY/SHRFMLA extents, LABELSST references and SST count boundaries.
- It tracks maximum row/column extents even when DIMENSIONS is absent, so a sparse far-away cell cannot bypass the dense-allocation limit. It rejects duplicate coordinates, out-of-range legacy coordinates, malformed record lengths and inconsistent multi-cell spans.
- XLS ceilings are deliberately conservative: **262,144 cell records**, **335,536 row/dense metadata slots**, **100,000 shared strings**, **350,000 BIFF records** and 50 sheets. The cell ceiling is calibrated to preserve the built-in PHE XLS replica exactly (65,536 rows × four columns, including its header = 262,144 cells). The prior 269,752-cell stress fixture consumed +352 MiB in one CI run; using the PHE ceiling reduces the measured worst-case parse delta to +295 MiB.
- BIFF CONTINUE is accepted only after continuable workbook-global record types listed by the MS-XLS globals grammar (SST, SupBook and MsoDrawingGroup); chained CONTINUE records retain the same owner, and a CONTINUE after a fixed-length record such as CODEPAGE is rejected. The regression test splits a BIFF8 SST Unicode string across SST and CONTINUE. BIFF5 and BIFF8 record-body ceilings are enforced separately, and BIFF5 row indices are capped at 16,384 independently of BIFF8's 65,536 rows. Unit tests cover valid SST continuation, orphan/invalid predecessor cases, version-specific limits and malformed runs.
- CFB v3 stream-size fields use only the low DWORD and ignore an uninitialized high DWORD from legacy writers, as required by [MS-CFB 2.6.3](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-cfb/b37413bb-f3ef-4adc-b18e-29bddd62c26e). CFB v4 continues to use the full 64-bit size; a regression test covers both paths.
- This is a bounded preflight for allocation-driving worksheet structures, not a complete semantic implementation of every BIFF record type. Unknown records are still passed to SheetJS after framing and the **350,000-record global cap**. The initial 1,000,000-record stress fixture caused **+397 MiB** parse-phase RSS (above the 384 MiB CI threshold) and failed CI; the cap was reduced and re-measured at exactly 350,000 records (349,994 zero-length unknown records plus six framing records), yielding **+138 MiB** in the PR run and **+140 MiB** in the push run. The record-heavy workload is now bounded empirically for Linux Node 24.22.3; independent review must still assess whether 350,000 provides acceptable compatibility for legitimate legacy XLS files.

### 11.3 Exact implementation-head CI evidence

The latest application/security implementation head is `b3c1dcdf3e554b6d7924c25f0b78c4d223ff2bde`. Both GitHub Actions [47485857686](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47485857686) (push) and [47485862106](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47485862106) (pull request) completed successfully on this exact head:
- Typecheck, benchmark, generated replica validation, production build, network/CSP guard, both memory-probe scripts, Playwright and npm audit all succeeded.
- Unit/property suite: **25/25 test files; 565/565 tests**.
- Browser suite: **16/16 Playwright tests** (Chromium full suite plus Firefox and WebKit compatibility smoke on Linux).
- Dependency audit: **0 vulnerabilities**.
- Environment: GitHub-hosted Ubuntu Linux, Node **v24.22.3**.
- XLSX probe: 99,960 worksheet cells, 983,100 dense slots; baseline 139 MiB, peak 212 MiB, **+72 MiB** in the PR run.
- XLS cell-ceiling probe: **262,144 cells** across 65,536 rows; baseline 131 MiB, peak 426 MiB, **+295 MiB** in the PR run (89 MiB below the 384 MiB CI threshold).
- XLS dense-slot probe: 99,841 populated cells, 1,310 rows, 335,360 dense slots; baseline 121 MiB, peak 317 MiB, **+196 MiB**.
- XLS row-metadata probe: 335,536 row records; baseline 137 MiB, peak 382 MiB, **+245 MiB**.
- BIFF record-flood probe: 350,000 total records in a 1,412,608-byte XLS; baseline 124 MiB, peak 262 MiB, **+138 MiB**. The earlier 1,000,000-record case reached +397 MiB and failed the threshold, motivating the 350,000 cap.
- All accepted-boundary measurements above were below the CI fail threshold of 384 MiB. They are single-run Linux/Node measurements, not universal memory guarantees for browsers/devices.

### 11.4 Acceptance decision — still NOT ACCEPTED
The code and tests now address the identified OOXML parser differentials and add bounded pre-SheetJS worksheet resource checks for XLSX and selected allocation-driving BIFF checks plus measured XLS parse-phase memory for XLS. The accepted XLS cell and BIFF record ceilings were reduced after empirical stress tests exposed high SheetJS memory use at the earlier settings. This does **not** independently prove the full safety of untrusted XLSX/XLS inputs on every runtime. The BIFF scanner does not semantically parse every BIFF record type; the memory probes are specific to Linux Node; other OS/device/browser memory behavior has not been established; and no independent security reviewer has accepted the result. XLSX and XLS therefore remain **NOT ACCEPTED**. Do not change USER_FILE_IMPORT_ENABLED=false until an independent review identifies no blocking issues, residual risks are resolved or expressly accepted, and broader runtime evidence is recorded.

## 12. Independent-audit remediation — 2026-12-06 (branch-only; not merged)

**Scope:** remediation of the independent whole-project audit of PR #22 at `e172ffb70b5c7a8a5319443892f6ea0da313a8b1`, on branch `fix/security-ooxml-parser-parity-20261205` starting from that exact commit. `USER_FILE_IMPORT_ENABLED=false` is unchanged; built-in replicas still use the internal `trustedInAppReplica` path. Every reproduction below used the pinned SheetJS 0.20.3 through the real `importWorkbook()` gate; measurements are single runs on Linux Node v22.23.5 unless stated, with peak RSS sampled every 10–50 ms — environment-specific evidence, not universal guarantees.

### 12.1 N1 — XLSX parts selected by content type or relationship (fixed)
- **Root cause.** The XML scan chose parts by file extension (.xml/.rels/.vml). SheetJS 0.20.3 chooses parts by `[Content_Types].xml` Override (`ct2type`: workbook, shared strings, styles, core/extended/custom properties, sheet metadata, people, external links, themes, calc chain), by relationship Type (comments, threaded comments) and by relationship Id captured with raw-text regular expressions (worksheet `legacyDrawing`, chartsheet `drawing`, chart in a drawing). Reproduced at `e172ffb`: a custom-properties Override at `/docProps/custom.dat` (151 MB part, 9.99 MB ZIP) was accepted and parsed by SheetJS, +540–673 MiB; the same part with an XML comment was also accepted.
- **Fix.** `src/io/sheetBudget.ts` now XML-scans **every** part except an explicit list of opaque media/binary extensions (`src/io/partKinds.ts`). A part with an unrecognized extension (or none) that is not well-formed XML is accepted only as opaque, and only if `[Content_Types].xml` explicitly declares a non-XML type that SheetJS does not parse. The scan also records every Relationship (by attribute local name; duplicate local names rejected) and a superset of the drawing relationship Ids SheetJS's raw-text regexes can capture. `src/io/packageParts.ts` then enforces, before SheetJS: no Default maps an opaque extension to XML; no opaque part carries an XML or SheetJS-parsed content type; every SheetJS-selected Override has a canonical verbatim PartName (no percent-encoding or dot segments), is a `.xml` part, exists (except themes/calc chain, which SheetJS does not read with our options) and was scanned; singleton roles are unambiguous; and no comments/threaded-comments relationship or drawing-referenced Id resolves — using a port of SheetJS's own `resolve_path` and `_xHHHH_` decoding — to an opaque part. Relationship Ids written with character references are rejected so SheetJS's raw Id and the scanned Id are identical. `ooxml.ts` now counts every content type SheetJS maps to the workbook, shared-strings and styles roles (it previously counted only the OOXML ones). Non-workbook ZIPs are reported as unsupported from the central directory, before any part is inflated.
- **Evidence.** `tests/io/packageParts.test.ts` (23 tests): the reproduced `.dat` case, comments in non-.xml parts, oversized `.dat`/extensionless parts, opaque Default mappings, opaque Overrides, noncanonical PartNames, dangling/duplicate singleton Overrides, all SheetJS workbook/shared-string types, external links, comments/`_xHHHH_`/drawing-Id relationships to opaque parts (including the regex matching element text), prefixed duplicate Targets and VML comments — every rejection asserts **zero SheetJS calls**. Legitimate packages (printer settings, background picture, core/app/custom properties, sheet custom-property binaries, vendor binary metadata with a declared non-XML type, empty relationship Ids, an unread dangling theme Override, a SheetJS-written workbook with properties) are accepted. After the fix the reproduction is rejected by the 8 MiB part limit with SheetJS never invoked (+2 MiB).

### 12.2 N2 — XLS summary property sets (fixed)
- **Root cause.** SheetJS parses `\u0005SummaryInformation` and `\u0005DocumentSummaryInformation` for every XLS and trusts `NumProps`, dictionary counts, vector counts and string lengths. Reproduced at `e172ffb`: a 10,752-byte XLS with a 64-byte SummaryInformation stream declaring 5,000,000 properties cost +440 MiB / 2.2 s, and 30,000,000 properties +2,642 MiB / 13.1 s, identically with and without a Node `Buffer` (browser-like reads past the end return `NaN` rather than throwing).
- **Fix.** `src/io/propertySets.ts` walks each section exactly as `parse_PropertySetStream`/`parse_PropertySet` do and `src/io/cfb.ts` applies it to every root-level stream whose name SheetJS's `CFB.find()` can match (upper-cased, U+0001–U+0006 read as `!`, U+0000 removed); a second matching root-level stream is rejected as ambiguous, and nested copies (never read by SheetJS) are ignored. Rejected before SheetJS: streams over 4 MiB; `NumSets` other than 1 or 2; `NumProps` above **1,000**; `8 + 8 × NumProps` beyond the declared section size or the stream; property offsets outside the value area; for NumSets 2, an `Offset0` other than 68 or an `Offset1` that does not follow set 0; string, blob, clipboard and dictionary lengths beyond the bytes present; dictionaries above 1,000 entries; vectors (heading pairs and titles) above 10,000 elements per stream. Where SheetJS itself throws before reading counts (wrong byte order; NumSets 1 with Offset0 ≠ 48; an unknown property id or type tag), validation stops at the same point instead of rejecting, so files that SheetJS already handled safely are not newly rejected. A section declared larger than the stream is read only within the bytes actually present.
- **Option considered.** Rebuilding a CFB that exposes only the Workbook stream was the preferred alternative, but the acceptance criterion requires unsafe streams to be **rejected** before SheetJS with zero calls, and a production CFB writer would widen the compatibility surface of every XLS import; strict validation was implemented instead.
- **Evidence.** `tests/io/propertySets.test.ts` (16 tests): the 5,000,000 and 30,000,000 reproductions, the 1,000 ceiling, NumSets 0/3/2³²−1, malformed offsets, truncated strings/blobs/thumbnails, oversized heading pairs/titles/dictionaries, an inconsistent second set, ambiguous names and the 4 MiB stream limit — all with zero SheetJS calls — plus accepted ordinary SummaryInformation/DocumentSummaryInformation (code page, strings, dates, counts, heading pairs, titles, user-defined dictionary), SheetJS-written XLS with document and custom properties, and the SheetJS stop-point cases. After the fix the reproductions are rejected in 2 ms with SheetJS never invoked.

### 12.3 OOXML range metadata (new finding, fixed)
- **Hyperlinks.** `parse_ws_xml_hlinks` creates a cell object for **every** cell of a hyperlink `ref` range. Reproduced at `e172ffb`: a 1,580-byte XLSX with `ref="A1:Z40000"` cost +120 MiB, `A1:CV100000` +917 MiB / 2.4 s, and `A1:XFD100000` was killed by the OS (exit 137) with a 6 GB heap. The worksheet scan now sees exactly the tags SheetJS's `/<(?:\w+:)?hyperlink [^<>]*>/` sees, applies a port of `parsexmltag`'s attribute-name normalization (prefixes, `_suffix`, case) to collect every candidate `ref`, rejects anything that is not an upper-case A1 range inside Excel's grid, and caps covered cells at **100,000 per workbook** (measured at the cap: +19 MiB).
- **Merged cells.** `!merges` holds one range object per `mergeCell`; 100,000 merges cost +21–27 MiB and the existing XML limits already bounded the count (300,000 exceeded the 8 MiB part limit). Every `mergeCell` element in any namespace is now validated (A1 range inside the grid, not reversed) and capped at **100,000 per workbook**.
- **Evidence.** `tests/io/worksheetRanges.test.ts` (8 tests) with zero-call assertions, aggregation across ranges, the exact budgets and SheetJS's attribute spellings.

### 12.4 BIFF records investigated against SheetJS 0.20.3

| Record(s) | SheetJS behaviour | Result at `e172ffb` | Disposition |
|---|---|---|---|
| MERGEDCELLS `0x00E5` | `cmcs` ranges read even past the record; `concat` per record | **Reproduced:** 10 records (2.5 KB) +157 MiB; 100 records (3 KB) +1,489 MiB / 8.5 s; 400 records killed | **Fixed:** length must equal 2 + 8·cmcs, ranges inside the grid, ≤ 100,000 ranges per workbook |
| HLINK `0x01B8`, HLinkTooltip `0x0800` | every cell of the range is visited, in any substream including the globals | **Reproduced:** one 2.5 KB record over 65,536 × 65,536 took 28 s; 20 records over 65,536 × 256 took 2.4 s; an HLINK in the globals was processed (1.8 s) | **Fixed:** range inside the grid, ≤ 100,000 covered cells per workbook, checked in every substream |
| PALETTE `0x0092`, CLRTCLIENT `0x105C` | `ccv` colours read past the record | **Reproduced:** 100 records +100–120 MiB / 1.7–1.9 s (linear in record count) | **Fixed:** length must equal 2 + 4·ccv, ccv ≤ 56 |
| ARRAY `0x0021/0x0221` × FORMULA | each formula cell scans every array formula of the substream | **Reproduced:** 20,000 × 20,000 took 3.8 s; 120,000 × 120,000 (6 MB) took 155 s | **Fixed:** arrays × formulas ≤ 25,000,000 per substream (measured at the cap: 184 ms) |
| Cell ids `0x0002–0x0005`, FORMULA `0x0206/0x0406` | BIFF2–4 cell records still turned into cells inside BIFF8 streams | **Reproduced:** 300,000 cells (above the 262,144 cap) accepted, +398 MiB; 65,536 cells at column 255 bypassed the dense-slot cap, +271 MiB | **Fixed:** counted as cell records; cell records in the globals rejected; chart-sheet cached cells and NOTE cells budgeted |
| FORMULA/STRING, PtgArray | formula tokens bounded by the record; PtgArray values read past the record throw ("Bad SerAr") | Not reproduced as a risk (fails fast) | Bounded by existing framing; STRING reuses its formula cell |
| NOTE `0x001C` / OBJ `0x005D` / TxO | NOTE creates one cell; OBJ sub-records bounded by the record; TxO bounded by its CONTINUE lengths | NOTE without OBJ makes SheetJS throw; 100,000 NOTEs bounded (+33 MiB) | NOTE now counted in the cell/dense budgets; OBJ/TxO bounded by analysis, **not stress-measured** |
| FEAT `0x0868` | no parser in SheetJS's XLS table | Skipped by SheetJS | No action |
| EXTERNSHEET `0x0017`, XFExt `0x087D`, CompObj | count-driven but SheetJS checks the length or throws on the first over-read; CompObj strings are bounded by the buffer | Not reproduced (fails fast or bounded) | No action |

`tests/io/biffRecords.test.ts` (14 tests) covers each fixed row with zero-call assertions and accepts ordinary merges, palettes, hyperlinks, array formulas and a SheetJS-written XLS with merges and a hyperlink. **Not exhaustive:** SheetJS has more nested record parsers than were individually reviewed; the record-level classification above covers the listed types and those found by scanning SheetJS's XLS record table for count-driven loops.

### 12.5 Single source of truth for limits and messages
`src/io/limits.ts` now holds `XLSX_PREFLIGHT_LIMITS` and `BIFF_PREFLIGHT_LIMITS`; `sheetBudget.ts`, `biff.ts` and `scripts/k5/sheetjsXlsPhase.ts` read them and every user-facing limit label is generated from them. This corrects the stale labels "BIFF records (1,000,000)" → 350,000 and "BIFF worksheet cell records (270,000)" → 262,144, and the stale `biff.ts` comment that cited the retired 269,752-cell fixture.

### 12.6 Source CSV path (active)
Path: `SourceCompare.tsx → WorkerClient → analyze.worker.ts → decodeCsvBytes() → parseCsv() → compareSource()`.
- **Main thread.** The file was read at selection and kept in state (50 MB) and a further copy (`slice()`) was made for each comparison (100 MB transient). The file handle is now kept and read only when Compare is pressed, straight into the buffer that is transferred (zero-copy) to the worker.
- **Worker.** `decodeCsvBytes` checks the 50 MB limit before decoding; the string costs about 1× (Latin-1) or 2× (other text) the byte size. `parseCsv` grew each field one character at a time; V8 cons-string chains made a 50 MB CSV peak at **+730 MiB** (2M short fields), **+1,624 MiB** (1 MiB fields), **+1,226 MiB** (escaped quotes) and **+1,308 MiB** (Arabic text). Fields are now slices of the text: **+99 / +50 / +124 / +74 MiB** for the same inputs, 4–9× faster. `tests/io/sourceCsvEquivalence.test.ts` proves identical rows, errors, limits and line numbers against the previous parser (5,000 random inputs plus boundary cases).
- **Not measured:** `compareSource()` structures and browser heap behaviour; the limits (50 MB, 250,000 rows, 256 columns, 2,000,000 cells, 1 MiB per field) are unchanged.

### 12.7 Compatibility
- A corpus of **771** real-world and adversarial spreadsheets from the Apache POI test-data set (418 `.xls`, 353 `.xlsx`; used locally only, not committed) was imported through the gate with the real SheetJS before and after the changes: **326/418 XLS and 297/353 XLSX accepted in both**, with **no newly rejected file**. Intermediate versions of the fix that did reject files led to the refinements described above (sheet custom-property binaries, empty relationship Ids, unread dangling theme Overrides, extensionless vendor binaries, nested property-set streams, section sizes larger than the stream).
- Built-in RR (XLSX) and PHE (XLS) replicas, SheetJS-written XLSX/XLS with document/custom properties, merges and hyperlinks all import with exactly one SheetJS call.

### 12.8 Worker protocol, UI sinks and memory probes (inspected)
- Worker messages are typed (`protocol.ts`); the client ignores messages from stale instances (`workerId`) and correlates replies by `requestId`; `analyze` calls `importWorkbook()` without `trustedInAppReplica`, so user files stay behind `USER_FILE_IMPORT_ENABLED=false`; transfers are explicit.
- No `dangerouslySetInnerHTML`, `innerHTML`, `eval`/`new Function`, dynamic `href` or `window.open` exists in `src/`; workbook-derived text is rendered by React as text; downloads are limited to in-app replica files with fixed names (`src/ui/download.ts`).
- `scripts/k5/sheetjsPhase.ts`/`sheetjsXlsPhase.ts` measure process RSS (`/proc/self/status`) around a single SheetJS parse of generated fixtures at the cell, dense-slot, row-metadata and record-count ceilings in a Node worker thread. They do **not** measure browser heaps, the new hyperlink/merge/property-set/array budgets (measured separately above), or other operating systems. Local re-runs: XLSX +60 MiB; XLS cells +315 MiB, dense +114 MiB, row metadata +252 MiB, record flood +142 MiB (Node v22.23.5).

### 12.9 Not verified in this pass
- Browser memory: Playwright's Chromium could not be installed in the remediation environment (download host blocked), so no browser heap was measured; all figures above are Node/Linux.
- A complete review of every nested SheetJS BIFF/OOXML parser (beyond §12.1–§12.4); OBJ/TxO under stress; `compareSource()` memory.
- Independent re-review of this remediation. XLSX and XLS therefore remain **NOT ACCEPTED** and `USER_FILE_IMPORT_ENABLED=false` remains mandatory.

### 12.10 Exact implementation-head CI evidence
Implementation head `043e20a` with its documentation commit `654abd3`. GitHub Actions push [47579516057](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47579516057) and pull-request [47579520539](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47579520539) both succeeded on `654abd3`:
- Typecheck, benchmark, generated replica validation, production build, network/CSP guard, both memory-probe scripts, Playwright and npm audit all succeeded.
- Unit/property suite: **30/30 test files; 628/628 tests** (565 before this pass; +63).
- Browser suite: **16/16 Playwright tests** (Chromium full suite plus Firefox and WebKit compatibility smoke on Linux).
- Dependency audit: **0 vulnerabilities**. Environment: GitHub-hosted Ubuntu Linux, Node **v24.22.3**.
- Memory probes (push / PR, peak over baseline): XLSX 99,960 cells **+70 / +69 MiB**; XLS 262,144 cells **+295 / +293 MiB**; XLS dense 335,360 slots **+174 / +174 MiB**; XLS row metadata 335,536 slots **+246 / +246 MiB**; 350,000-record flood **+139 / +142 MiB** — all below the 384 MiB CI threshold. Single-run Linux/Node results, not universal guarantees.


## 13. Focused final security closeout — 2026-12-06 (branch-only; not merged)

**Scope:** the focused closeout of PR #22 on branch `fix/security-ooxml-parser-parity-20261205`, starting from `9f866fb0deedb9af8a1eab4146893f8fe0a153ad`. `USER_FILE_IMPORT_ENABLED=false` is unchanged and nothing is merged or deployed. Every reproduction used the pinned SheetJS 0.20.3 through the real `importWorkbook()` gate on Linux Node v22.23.5. Memory is the process high-water mark (`VmHWM`, reset through `/proc/self/clear_refs` before the measured step) over the resident set before it, from single runs. These are environment-specific evidence, not universal guarantees. "Fixed" below means implemented, regression-tested locally with zero-SheetJS-call assertions and re-run in CI (§13.9). It was reviewed by the implementing agent only and has **not** been independently verified.

### 13.1 OBJ and TxO (investigated)
- **OBJ `0x005D`.** `parse_Obj` walks the sub-records (`ftCmo`, then each `ft`/`cb` pair) inside the record, advancing at least 4 bytes per iteration. 3,000 maximal OBJ records (24.9 MB of input) took 1.6 s and about 0 MiB; 65,535 distinct object ids were trivial. Bounded by the record and the file, so no guard was added.
- **TxO `0x01B6`.** The text length `cchText` (≤ 65,535) is read from the record and the text from the following CONTINUE records, so a single TxO is bounded. The real cost was **record merging** (§13.2): a TxO followed by a 24 MB CONTINUE run cost +433 MiB, and a drawing followed by one cost +363 to +596 MiB. Both are now rejected with zero SheetJS calls by the CONTINUE-run caps. A TxO with 120 continuation records of 8 KiB in a sheet is accepted (+18 MiB).

### 13.2 CONTINUE records merged into the preceding record (new finding, fixed)
- **Root cause.** SheetJS's `slurp()` appends every following CONTINUE-type record (`0x003C`, `0x0812`, `0x0875`, `0x087F`) to the preceding record's payload before that record is parsed. `parse_MulRk` then derives its cell count from the merged length. Reproduced at `9f866fb`: a MULRK followed by CONTINUE records, in a 15.9 MB file, produced 2.6 million cells (+1,089 MiB, 3.6 s), bypassing the 262,144-cell budget; a 4 MB file cost +381 MiB.
- **Fix (`src/io/biff.ts`).** A CONTINUE-type record that follows a record whose length the scanner checks (cell records, MULRK/MULBLANK, ARRAY, SHRFMLA, NOTE, MERGEDCELLS, PALETTE, CLRTCLIENT, HLINK, HLinkTooltip and the other length-checked records) is rejected, in worksheets and in the globals. Continuation runs after other records are capped at **1 MiB per run in a sheet** and **8 MiB per run in the globals**. The largest runs in the corpus's 418 XLS files are 60 KB in a sheet (a TxO) and 2.4 MB in the globals (MsoDrawingGroup).
- **Evidence.** `tests/io/biffRecords.test.ts`: MULRK + CONTINUE; `0x0812`/`0x0875`/`0x087F` after NUMBER; PALETTE + `0x0812` in the globals; run caps at 127 vs 128 records of 8 KiB in a sheet and at 1,021 in the globals; continued TXO/STRING/drawing records accepted. Every rejection has zero SheetJS calls.

### 13.3 Formula text volume (new finding, fixed)
- **Root cause.** SheetJS expands shared formulas into every dependent cell. OOXML `shift_formula_xlsx` copies the master text into every dependent; in XLS, each FORMULA holding PtgExp is rendered as text against its SHRFMLA. EXORCELL's model then parses and keeps every formula, at about 85–135 bytes per character plus about 1 KB per formula cell.
- **Reproduced at `9f866fb`.**
  - XLS shared formulas: 40 KB +446 MiB; 70 KB +726 MiB; 321 KB with 10,000 dependents reached 4.8 GB and 41 s.
  - XLS long ordinary formulas: 15.8 MB +720 MiB.
  - XLSX shared formulas with references: a 310 KB file took 26.5 s and +776 MiB.
  - XLSX long formulas: a 47 KB file cost +621 MiB, of which SheetJS 12 MiB and the rest the model.
- **Fix.**
  - A workbook formula-text budget of **4,000,000 characters**.
  - XLSX Stage A (`sheetBudget.ts`) sums the text of every `<f>` element in any namespace. Each empty shared-formula dependent is counted at the length of the sheet's longest shared master.
  - XLS Stage A (`biff.ts`) budgets formula token bytes at **8,000,000** per workbook. This covers FORMULA, ARRAY and SHRFMLA token bytes, plus each PtgExp reference at the size of the longest SHRFMLA in its substream.
  - Stage B (`importWorkbook.ts`) enforces the exact character total on SheetJS's output before the model is built.
  - The largest formula text in the corpus is 1.96 million characters (`StringContinueRecords.xls`).
- **Evidence.** `tests/io/formulaBudget.test.ts` covers:
  - XLSX shared expansion and long formulas rejected in Stage A with zero calls;
  - shared dependents of a short master and formulas within budget accepted;
  - Stage B rejection after one call.

  `tests/io/biffRecords.test.ts` covers XLS shared expansion and long formulas rejected with zero calls, and 20,000 short shared dependents accepted.

### 13.4 XLSX array-formula scan (new finding, fixed)
- **Root cause.** With `cellFormula` on, `parse_ws_xml_data` records each `<f t="array" ref="X:Y">` range and, for every later cell, scans all recorded ranges. The cost is quadratic within a sheet. Reproduced at `9f866fb`: 20,000 array ranges and 20,000 cells (a 276 KB file) took 4.8 s; 45,000 and 45,000 (620 KB) took 29.5 s.
- **Fix.** The worksheet scan counts every `f` element with any attribute value `array` (a superset) and caps array ranges × cell elements at **25,000,000 per worksheet**, the same budget as the BIFF ARRAY × FORMULA scan. After the fix all three probes are rejected in 136–142 ms with zero SheetJS calls.
- **Evidence.** `tests/io/formulaBudget.test.ts`: 7,500 array ranges, and 300 ranges followed by 90,000 cells, rejected with zero calls; 200 ranges with 50,000 cells, and 4,000 ranges, accepted.

### 13.5 Cells created outside `<sheetData>` (new finding, fixed)
- **Root cause.** SheetJS creates a worksheet cell (a `{t:"z"}` stub) for:
  - every comment and threaded-comment address (`sheet_insert_comments`), decoded with `decode_cell()`, which takes every digit as the row and every A–Z letter as the column with no grid check;
  - every legacy-drawing `Note` shape's `<x:Row>`/`<x:Column>` (`parse_vml` → `ws_get_cell_stub`);
  - every cell of a hyperlink range.

  These cells widen the dense row arrays that the gate's cell walk then visits. The hyperlink budget limited the number of cells, not their width. SheetJS itself took under 0.5 s in every case below; the time is the walk.
- **Reproduced at `9f866fb` (all accepted by the gate).**

  | Input | Size | Time |
  |---|---|---|
  | One comment at row 200,000,000 | 2 KB | 6.1 s, linear in the row (row 4,000,000,000 did not finish in 120 s) |
  | 100,000 comments along column XFD | 472 KB | 38 s |
  | One hyperlink `XFD1:XFD100000` | — | 37 s |
  | One VML note anchor at row 40,000,000 | 2 KB | 1.3 s |
  | 20,000 VML notes at column XFD | 62 KB | 7.8 s |
- **Fix.**
  - `CellStubCollector` in `sheetBudget.ts` records a superset of these addresses in every scanned part: every `ref` that SheetJS's attribute parser could read on an element whose local name contains "comment", decoded exactly as `decode_cell()` does, and every non-negative `Row`/`Column` value.
  - The worksheet row cap (100,000) and column cap (16,384) are applied.
  - Each part's dense footprint is added to the workbook dense-slot budget (1,000,000) once for every relationship that resolves to that part (`packageParts.ts`).
  - Hyperlink-covered cells now also count toward the worksheet's dense footprint.
- **Evidence.** `tests/io/commentCells.test.ts` (11 tests) covers:
  - the reproductions;
  - SheetJS's address decoding (`A1:A200000`, `1A00001`, `XFE1`, `a1Z2Z3Z4`);
  - attribute and element spellings (`REF`, `x:ref`, `ref_x`, prefixed elements) and threaded comments;
  - the per-relationship count (accepted once, rejected when referenced twice);
  - VML far rows and columns and wide anchors;
  - accepted ordinary comments, notes and hyperlinks.

  Every rejection has zero SheetJS calls.
- **XLS.** XLS NOTE cells were already counted in the BIFF cell and dense budgets (§12.4). XLS HLINK sets `.l` only on cells that already exist: a hyperlink over 65,536 rows of column IV took 18 ms.

### 13.6 Scoped nested-parser inventory (reachable with `importWorkbook()`'s read options)
Options: `type:'array', dense:true, cellFormula:true, cellHTML/cellText/cellDates/cellStyles/cellNF/sheetStubs/bookVBA/WTF:false`. Only XLSX (OOXML ZIP) and XLS (CFB/BIFF8) reach SheetJS. XLSB, ODS, XML-2003, SYLK and Numbers are not classified as supported, and `.bin` worksheet parts are rejected by the package boundary (§12.1).

**Assessment key:**
- **Sufficient** — guarded before SheetJS and reproduced/regression-tested.
- **Bounded** — the cost is limited by an existing size limit, and is measured or reasoned rather than separately guarded.
- **Unverified** — not individually stress-tested.

**XLSX (OOXML)**

| Parser / part | Input-controlled loops / allocations | Existing protection | Assessment | Remaining issue / evidence |
|---|---|---|---|---|
| ZIP container (zip.js) | entries, inflated sizes, headers | 25 MB file, 10,000 entries, CRC, overlap and descriptor checks, chunk-level cancellation | Sufficient | none (§9–§10) |
| Content types, root/workbook rels, workbook | Overrides, relationships, sheet list | strict XML scan of every non-opaque part (8 MiB / 32 MiB), content-type and relationship boundary, 50 sheets | Sufficient | none (§11–§12.1) |
| Worksheet `sheetData` cells | cell objects, dense rows × columns | 100,000 cell elements, row ≤ 100,000, 1,000,000 dense slots; Stage B 2,000,000 non-empty cells | Sufficient | CI XLSX +70 MiB at the ceiling |
| Hyperlinks | one cell per covered cell; row width | 100,000 covered cells; **footprint now in the dense budget** | Sufficient | §12.3, §13.5 |
| Merge cells | one range per merge | 100,000 ranges, grid-checked | Sufficient | §12.3 |
| Shared formulas | master text copied into each dependent | **4,000,000 formula characters (Stage A estimate + Stage B exact)** | Sufficient | §13.3 |
| Array formulas | ranges × cells scan | **25,000,000 per worksheet** | Sufficient | §13.4 |
| Ordinary formula text | model parse ~85–135 B/char | **4,000,000 characters** | Sufficient | §13.3 |
| Comments, threaded comments | one cell per address (unbounded `decode_cell`) | **row/column caps + dense footprint per relationship** | Sufficient | §13.5 |
| VML legacy drawing | one cell per Note anchor | **row/column caps + dense footprint per relationship** | Sufficient | §13.5 |
| Shared strings | one string (+ rich runs) per `si` | 8 MiB part, 600,000 elements per part (1,000,000 in total) | Bounded (stress-measured) | §18.3: 299,999 entries; SheetJS resolves the final entry |
| Styles (number formats, XFs) | arrays per entry | 8 MiB part, element limits | Bounded (stress-measured) | §18.3: 350,000 cellXfs in a valid package; parse completed |
| Core/app/custom properties | one property per element | XML scan, content-type boundary | Sufficient | §12.1 (`.dat` reproduction) |
| Drawings, charts (raw-text Id regexes) | relationship lookups | referenced Ids must target scanned parts | Sufficient | §12.1 |
| Defined names | one entry per `definedName` | 8 MiB part, element limits | Bounded (stress-measured) | §18.3: 25,000 names materialized by SheetJS | 
| External links, people, remaining metadata | arrays per element | 8 MiB part, element limits | Bounded | still not stress-measured independently |

**XLS (CFB / BIFF8)**

| Parser / record | Input-controlled loops / allocations | Existing protection | Assessment | Remaining issue / evidence |
|---|---|---|---|---|
| CFB container | sectors, FAT/mini-FAT chains, directory | full structure checks (§9, §11) | Sufficient | none |
| Summary property sets | NumProps, dictionaries, vectors, strings | `propertySets.ts` (§12.2) | Sufficient | none |
| Substream framing (BOF/EOF, BoundSheet) | records, substreams | 350,000 records, 50 sheets | Sufficient | CI flood +139 MiB |
| Cell records (incl. BIFF2–4 ids) | cells, dense slots | 262,144 cells, 335,536 slots | Sufficient | CI +295 MiB |
| MULRK / MULBLANK + CONTINUE | count from merged length | **CONTINUE after length-checked records rejected** | Sufficient | §13.2 |
| Generic CONTINUE runs (drawing, TxO, SST, …) | merged payload per record | **1 MiB per run in a sheet, 8 MiB in the globals** | Sufficient | §13.2 |
| SST | strings | 100,000 shared strings | Sufficient | §11 |
| MERGEDCELLS, PALETTE/CLRTCLIENT, HLINK/HLinkTooltip | count- and range-driven loops | exact lengths, grid checks, 100,000 budgets | Sufficient | §12.4 |
| ARRAY × FORMULA | per-formula scan of arrays | 25,000,000 per substream | Sufficient | §12.4 |
| SHRFMLA / PtgExp, FORMULA tokens | text rendered per cell | **8,000,000 token bytes; Stage A estimate + Stage B exact 4,000,000-character ceiling** | Sufficient | §§13.3, 18.2 |
| PtgName / NAME | name lookups per token | **8,000,000 token bytes; 4,000,000 rendered characters** | Sufficient | §§15–18; exact names and XTI text are charged in Stage A |
| PtgArray / PtgExtraArray | dimension- and value-driven allocations and formula text | **262,144 aggregate elements, complete payload validation, 4,000,000 formula characters** | Sufficient | §18.1; malformed and over-budget inputs rejected before SheetJS |
| NOTE / OBJ / TxO | one cell per NOTE; sub-records; text | NOTE in cell/dense budgets; CONTINUE caps | Sufficient | §12.4, §13.1 |
| EXTERNSHEET, XFExt, CompObj, FEAT | count-driven or unparsed | SheetJS length checks / throws; FEAT not parsed | Bounded | §12.4 |
| Drawing groups (MsoDrawing*) | merged payload | CONTINUE run caps | Sufficient | corpus max 2.4 MB in globals |

**Not exhaustive.** This covers the record types and parts reachable with the options above that allocate or loop in proportion to input. It was built by reading SheetJS 0.20.3's XLSX read path and XLS record table, and by searching for every cell-creating site. Less common record parsers that were not individually listed, and the rows still marked "Bounded" without a §18 measurement, have not been stress-tested.

### 13.7 Source CSV comparison path (measured)
Path: `decodeCsvBytes() → parseCsv() → compareSource()`, measured stage by stage in Node v22.23.5 with `VmHWM` reset before each stage. The input buffer (≤ 50 MB) is held in addition and is not counted below. Values are MiB over the RSS before the stage; "retained" is what the stage leaves allocated.

| Workload | decode peak | parse peak / retained / time | compare peak / retained / time | combined |
|---|---|---|---|---|
| short fields, 45.6 MB, 250,000 rows, 2,000,000 cells, key-based | +44 | +39 / +36 / 855 ms | +49 / +8 / 645 ms | +88 |
| same, count-based (no key) | +44 | +27 | +24 | +76 |
| 2,000,000 one-character cells, 5.4 MB, key-based | +5 | +41 | +51 | +50 |
| large fields (200 KB each), 52 MB | +50 | +0 | +5 | +56 |
| quoted fields with escapes, 52 MB | +50 | +40 | +32 | +96 |

`compareSource()` memory is reported separately from parse memory as required. Its peak is at most +51 MiB, and the key-based run retains only +8 MiB. Worst estimate for the whole path including the transferred buffer: about 190 MB. The limits are unchanged (50 MB, 250,000 rows, 256 columns per row, 2,000,000 cells, 1 MiB per field) and no code was changed: no material problem was found. **Not measured:** the workbook model held alongside the comparison, and browser heap behaviour on this path.

### 13.8 Browser memory — method (Chromium only)
`tests/e2e/browser-memory.spec.ts` runs inside the existing Playwright CI job on the GitHub-hosted Linux runner. Method:
- It bundles `tests/e2e/memory/probeWorker.ts` with Vite. The bundle is the production `importWorkbook()` gate plus SheetJS 0.20.3, as in the app worker.
- For each fixture, in three fresh browser contexts on the production preview: wait for the app's worker to be Ready, load the fixture bytes and start the probe worker; then read the new renderer process's `VmRSS` (baseline), reset its `VmHWM`, transfer the bytes for import, and read `VmHWM` (peak) and `VmRSS` (retained) from `/proc`.
- Fixtures are the same generated ceilings the Node probes use: XLSX 99,960 cells / 983,100 dense slots; XLS 262,144 cells; XLS 99,841 cells / 335,360 slots.

It records **operating-system process memory of the Chromium renderer that hosts the page and its dedicated worker**. That is not a JavaScript-heap figure and not directly comparable with Node RSS. It is evidence only, with no pass/fail threshold. Firefox and WebKit are **not** measured. Results are in §13.9.

### 13.9 Exact implementation-head CI evidence
Implementation head `a394cbd4554066af57c2d3e8677140de4f370214`. Both GitHub Actions runs succeeded on it: push [47639504611](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47639504611) and pull-request [47639508265](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47639508265).
- Steps: typecheck, benchmark, generated replica validation, production build, network/CSP guard, both Node memory-probe scripts, Playwright and npm audit.
- Unit/property suite: **32/32 test files; 652/652 tests** (628 before this pass).
- Browser suite: **17/17 Playwright tests** (the 16 existing tests plus the Chromium memory measurement).
- Dependency audit: **0 vulnerabilities**.
- Environment: GitHub-hosted runner image `ubuntu-26.04` (20261111.635), Node **v24.22.3**.
- Node parse-memory probes (push / PR, peak over baseline):

  | Workload | Push | PR |
  |---|---|---|
  | XLSX 99,960 cells | +72 MiB | +66 MiB |
  | XLS 262,144 cells | +296 MiB | +292 MiB |
  | XLS dense 335,360 slots | +194 MiB | +191 MiB |
  | XLS row metadata 335,536 slots | +248 MiB | +246 MiB |
  | 350,000-record flood | +141 MiB | +139 MiB |

  All are below the 384 MiB CI threshold.

**Browser memory (Chromium 159.0.8154.6, headless, Linux x64; method in §13.8).** Renderer process memory in MiB, 3 runs per workload in each CI run:

| Workload | Baseline RSS | Peak (VmHWM) | Peak over baseline (push runs / PR runs) | RSS after import | Import time |
|---|---|---|---|---|---|
| XLSX 99,960 cells / 983,100 dense slots | 171–173 | 254–258 | **+85, +84, +84 / +84, +83, +84** | 247–255 | 518–826 ms |
| XLS 262,144 cells (cell ceiling) | 183–185 | 377–379 | **+194 ×3 / +194 ×3** | 377–379 | 542–773 ms |
| XLS 99,841 cells / 335,360 dense slots | 175–176 | 280–298 | **+105, +122, +106 / +106, +106, +107** | 280–298 | 209–308 ms |

- `VmHWM` was reset successfully before every import (`hwmResetBeforeImport: true`).
- These figures are operating-system memory of the renderer that hosts the page and the probe worker. They include the parsed SheetJS workbook and the EXORCELL model, which the probe keeps alive until it posts its result. The RSS after import stays near the peak because the renderer had not returned that memory to the OS when it was read; this says nothing about retention by the app.
- Single browser, single OS, CI hardware. **Firefox, WebKit, other operating systems and mobile devices were not measured.**

### 13.10 Status after this pass
- **Implemented, tested locally and CI-verified:** §13.2–§13.5 guards. Locally: 32 files, 651 passed, 1 skipped (a permission test of the CSP guard that cannot run as root; it runs in CI). In CI on `a394cbd`: 652/652 tests and 17/17 Playwright tests. Typecheck, production build and the network/CSP guard pass in both.
- **Compatibility:** the 771-file Apache POI corpus (used locally, not committed) gives **326/418 XLS and 297/353 XLSX accepted, unchanged, with no newly rejected file**. Accepted XLSX files include 25 with comments, 3 with threaded comments, 28 with VML, 13 with hyperlinks and 5 with array formulas. The built-in RR (XLSX) and PHE (XLS) replicas import with exactly one SheetJS call.
- **Reviewed by the implementing agent only.** This is not an independent security review or acceptance.
- **Still unverified:**
  - independent re-review of §12 and §13;
  - browser memory on Firefox and WebKit (Chromium on Linux was measured, §13.9);
  - any browser or OS other than the Linux CI runner;
  - mobile devices;
  - the "Bounded" inventory rows under stress;
  - SheetJS record parsers outside the inventory.
- **XLSX and XLS remain NOT ACCEPTED, and `USER_FILE_IMPORT_ENABLED=false` remains mandatory.**

## 14. Focused verification of the remaining formula-budget risks — 2026-12-06 (branch-only; not merged)

**Scope:** a diagnostic pass starting from `b34182d39a39cb0ff8b15fea5029b287da4eec4d`. `main` was at `c883fcb`, and PR #22 was an open Draft. All runs used the real `importWorkbook()` gate and the pinned SheetJS 0.20.3 on Linux Node v22.23.5, in separate processes. Memory is the `VmHWM` peak over the RSS before the step. `USER_FILE_IMPORT_ENABLED=false` is unchanged. Everything here was implemented and reviewed by the implementing agent only and is **not** independently verified.

### 14.1 X1 — XLSX shared-formula shifting (reproduced, fixed)
- **Code path.** `parse_ws_xml_data` (xlsx.mjs, lines ~16254–16280):
  - A master `<f t="shared" si>` is stored as `sharedf[parseInt(si)] = [ftag, text, masterCell]`.
  - Every cell with an empty `<f …></f>` or `<f …/>` gets `shift_formula_xlsx(text, masterCell, cell)`. The self-closing branch does not check `t`.
  - `shift_formula_str` rewrites each relative reference matched by `crefregex` to `encode_col(col+Δc)` / `encode_row(row+Δr)`, unclamped. A dependent can therefore be longer than its master (`A1` → `A99001`).
- **Old Stage A estimate.** The sum of non-empty `<f>` text plus *dependents × longest shared master*. Calibration: the gate's reported values (4,000,022 and 4,000,321) equalled that formula exactly.
- **Reproduction.** The fixture is valid and stays within every other limit: 99,001 cells, rows ≤ 99,001, 198,002 dense slots, a 6.8 MB worksheet in a 510 KB file. It has one master `A1+…+A1` (13 references, 38 characters) in A1 and 99,000 empty dependents below it. Two runs gave identical results:

  | Measure | Result |
  |---|---|
  | Old Stage A estimate | **3,762,038**, accepted |
  | `xlsx.read()` | called once |
  | Dependents | 99,000 |
  | SheetJS `cell.f` total | **8,765,712** (longest dependent 90 characters) |
  | Stage B | rejected, stopping at 4,000,032 |
  | SheetJS phase | 1.6–1.7 s |
  | Peak memory | +81–83 MiB |

  Defense in depth held, because the model was never built. The calibration case behaved the same way: 13,376 dependents of a 299-character master were estimated at 3,999,723 and produced 8,239,923 characters.
- **Fix (`sheetBudget.ts`, `SharedFormulaBound`).** Each empty `<f>` in a cell is charged the **exact** length SheetJS will give it:
  - It reproduces SheetJS's master text: entity decoding, `_xHHHH_`, removal of `_xlfn.`, and one extra character per line feed for raw CR LF pairs.
  - It matches references with SheetJS's own `crefregex`, copied verbatim.
  - It sums `String(v+Δr)` and `encode_col(c+Δc)` lengths with digit and letter thresholds over the master's sorted relative references. This is O(log n) per dependent.

  The master is looked up by SheetJS's key: stored under `String(parseInt(si))`, looked up by `si`. A key that receives two masters is charged a sound aggregate of both. A text with a code point above U+FFFF is charged at the grid's extremes, because SheetJS's `fromCharCode` truncation could turn it into a letter or digit. The exact Stage B check is unchanged.
- **Why it is conservative.** For each dependent, the charge is at least the length SheetJS produces for the master it will actually use. This holds because the scanner's cell coordinates and `si` keys are made identical to SheetJS's (§14.2): an unknown key gets 0 because SheetJS produces no formula for it, and repeated keys take the maximum over every candidate. **Not "proven impossible"**: this relies on the parity rules below and on the code reading recorded here.
- **Results.**
  - The reproduction is now rejected **in Stage A at 4,000,032 with zero SheetJS calls**, the exact value at which Stage B had crossed.
  - The same shape is accepted up to **46,047 dependents (3,999,942 characters, confirmed with the real parser)** and rejected at 46,048 (4,000,032).
  - A seeded differential check ran 56 random sheets (4 seeds). They mixed one to three masters, relative and absolute references, ranges, sheet references, strings, `_xlfn.`, `_xHHHH_` and CR LF, with dependents above, below and right of their master. Result: **0 unsound** and **0 wrongly rejected**. Stage A rejected exactly the 19 sheets whose real SheetJS total exceeded 4,000,000, and Stage B was never reached.
  - An earlier aggregate bound (maxima across masters) was sound, but rejected 26 of those 56 sheets at 2.8–3.4M real characters, so it was replaced.
- **Evidence:** `tests/io/sharedFormulaShift.test.ts` (6 tests, one with the real SheetJS).

### 14.2 X2 — cell addresses SheetJS reads differently (reproduced while verifying X1, fixed)
The X1 bound needs the dependent and master coordinates *as SheetJS derives them*, and they differed:
- `parsexmltag` reads `x:r`, `R` and `r_x` as `r`, does not decode entities, and stops at the first `>`.
- An `r`-less cell takes its column from the last raw `/r=["']…["']/` in its row.

Reproduced at `b34182d` and accepted by the gate (SheetJS itself took ≤ 11 ms; the time is the gate's walk over the rows SheetJS created):

| Divergence | Size | Rows created | Gate walk time |
|---|---|---|---|
| `x:r="A40000000"` beside `r="A1"` | 1.5 KB | 40,000,000 | 1.1 s |
| `r="A&#57;&#57;&#57;99"` | 1.5 KB | 57,575,799 | 1.5 s |
| 20,000 `r`-less cells whose text holds `r="XFD"` | 54 KB | rows widened to 16,384 | 8.5 s |

The cost is linear, reaching minutes near row 4,294,967,294. This is the same class as §13.5.

**Fix (`sheetBudget.ts`).**
- A raw start/end-tag check, `CellTagRawCheck`, applies to `c`, `row` and `f` tags:
  - no `&` or `>` inside attribute values;
  - a `\w+` prefix;
  - `<c` followed by a space, `/` or `>`;
  - `name="value"` with no space around `=` in cells;
  - `</row>` written exactly so.
- No attribute other than the plain `r` may be read as `r` on `c`/`row`.
- In a row that contains `r`-less cells, no other text or attribute may match `rregex`.
- `<sheetData>` may contain only rows, and rows contain no text.
- A cell has at most one `f`, as a direct child, with no child elements, and no other element whose name SheetJS's formula patterns match.
- The plain `si` must be canonical and unique as SheetJS reads it, and formula text may not contain anything `parsexmltag` could read as `si=`.
- The scanner tracks SheetJS's `tagr`/`tagc` and `decode_cell()` address for every cell.

**Compatibility.** None of these patterns occurs in the 297 accepted corpus XLSX files (335,658 `<c>` tags; 3 files have 4,892 `r`-less cells and are still accepted). The full 771-file corpus is unchanged: **326/418 XLS and 297/353 XLSX accepted, no newly rejected file**.

**Evidence:** `tests/io/cellAddressParity.test.ts` (4 tests, 20 rejected shapes with zero calls, plus `r`-less and ordinary acceptance).

### 14.3 X3 — XLS `NAME` / `PtgName` (reproduced as an accounting gap; reported, not changed)
- **Code path.** `stringify_formula` → `case 'PtgName'` pushes the defined name's full `Lbl.Name` (up to 255 characters, from `parse_Lbl`'s `cch`). The token itself is 5 bytes in BIFF8, so a formula of `PtgName`+`PtgAdd` pairs (6 bytes each) expands about 43× over the token bytes that `maxFormulaBytes` (8,000,000) counts.
- **Reproduced** with a 255-character name and 7,799-byte formulas of 1,300 terms, each producing 332,799 characters:

  | Formulas | File size | Stage A | SheetJS characters | Stage B | SheetJS phase memory and time |
  |---|---|---|---|---|---|
  | 13 | 104 KB | accepted | 4,326,387 | rejected | — |
  | 100 | 791 KB | accepted | 33,279,900 | rejected | +22 MiB, 0.14 s |
  | 500 | 3.9 MB | accepted | 166,399,500 | rejected | +23 MiB, 0.42 s |

  SheetJS builds these as V8 rope strings sharing the name, and Stage B sums lengths without flattening them, so the measured cost stays small. The Stage A ceiling allows about 1,025 such formulas (≈341M characters); that size was not run.
- **Status.** Stage A underestimates; Stage B holds. **No BIFF change was made in this pass.** A follow-up would charge `PtgName`/`PtgNameX` tokens at their name's length before SheetJS, which needs a token walk in `biff.ts`. Other name-like tokens (`PtgNameX`, 3-D references with sheet names) were not investigated.

### 14.4 Status
- **Implemented and tested locally:** X1 and X2. 34 files, 661 passed, 1 skipped (the CSP-guard permission test, which cannot run as root). Typecheck, build, the network/CSP guard and replica validation pass. CI results for the final implementation head are recorded in the PR.
- **Reported only:** X3.
- **Still unverified:** independent review of §12–§14; Firefox/WebKit, other operating systems and device memory; the "Bounded" inventory rows; X3's Stage A accounting.
- **XLSX and XLS remain NOT ACCEPTED, and `USER_FILE_IMPORT_ENABLED=false` remains mandatory.**

## 15. XLS `PtgName` / `PtgNameX` formula-text accounting — 2026-12-06 (branch-only; not merged)

**Scope.** This pass started from `137a98b9e898464b44266e04dea3c8bcba7968dd`, with `main` at `c883fcb`, PR #22 an open Draft, and both CI runs on `137a98b` green. It covers the `PtgName` gap reported in §14.3 and a source-level check of `PtgNameX`. The XLSX code from §14 is unchanged. All results come from the real `importWorkbook()` gate and the pinned SheetJS 0.20.3 on Node v22.23.5, run in separate processes. The implementing agent did the work and reviewed it alone; it is **not** independently verified.

### 15.1 Source trace (SheetJS 0.20.3)

**Defined names (`NAME`, records 0x0018 / 0x0218)**
- `parse_Lbl` reads `cch`, then the name as 1-byte or UTF-16 characters (BIFF8) or a code-page string (BIFF5).
- Built-in names (`flags & 0x20`) map to `XLSLblBuiltIn[name.charCodeAt(0)]`.
- Each Lbl record is appended to `supbooks.names` and to the last supbook group, in stream order and in any substream. Its `Ref` is stringified at that moment, before it is appended.

**`PtgName` tokens**
- Token size: 5 bytes in BIFF8 (`nameindex` is 4 bytes), 15 in BIFF5.
- `stringify_formula` looks the name up in this order:
  1. `supbooks.names[idx − 1]`;
  2. `supbooks[0][idx]`;
  3. otherwise the literal `SH33TJSNAME` followed by the index.

  A missing `Name` is emitted as the text `undefined`, and a leading `_xlfn.` is stripped. The index is 1-based into `supbooks.names`, which matched the reproduced fixture.

**Shared and array formulas (`PtgExp`, `SHRFMLA`)**
- `sharedf` is workbook-wide and keyed by the previous FORMULA cell. `arrayf` is reset only at top-level BOFs.
- `PtgExp` is expanded **recursively** wherever it appears, in any `rgce`. A chain of SHRFMLA records that each reference the previous one twice doubled the work per level:

  | Levels | File size | SheetJS time |
  |---|---|---|
  | 12 | 3 KB | 19 ms |
  | 16 | 3 KB | 101 ms |
  | 19 | 3 KB | 586 ms |

  At about 30 levels this would take tens of minutes. A variant without `PtgAdd` keeps the output text tiny, so Stage B could not catch it.

**When SheetJS stringifies a formula**
- A FORMULA record. If its result is a string, the formula is stringified at the following STRING record instead. If its first token is a `PtgExp` with no master, only `.F` is set and nothing is stringified.
- A STRING record.
- A SHRFMLA record (the master cell).
- An ARRAY record.
- `addcell`, which re-stringifies a top-left array cell.
- A NAME record (its `Ref`).

**Unreferenced stream regions.** SheetJS reads the whole Workbook stream front to back, so it also parses records in gaps between substreams and after the last one. Stage A never examined those bytes. Reproduced: a 20-level chain hidden in a gap took 1.0 s, and in the tail 0.9 s.

### 15.2 `PtgNameX` conclusion — **expansion confirmed; guarded**
- **BIFF8 stringification.** `PtgNameX` emits a prefix (`<sheet>!`) plus `supbooks[ixti][idx].Name` or `supbooks[0][idx].Name`. When neither exists, it emits a piece of `get_ixti_raw(supbooks, ixti)`. For an **external SupBook**, that piece is `rgst[XTI[1]]` (optionally joined with `:` and a second name), an `XLUnicodeString` of up to 65,535 characters. `ExternName` has a `Name` only for add-in SupBooks (`parse_AddinUdf`, at most 255 characters).
- **BIFF5** emits `externbook.Name`, or `SH33TJSERRY`, or `undefined`: never more than 255 characters.
- **Reproduction** (a valid fixture: an external SupBook whose single sheet name is 65,535 characters, CONTINUE records with the option byte, and one ExternSheet XTI):

  | Case | File size | SheetJS characters | Outcome |
  |---|---|---|---|
  | One 7-byte token | 68 KB | 65,535 | accepted |
  | 2 formulas × 1,025 tokens | 84 KB | **134,348,798** | Stage A accepted; Stage B rejected only after the parse (+67 MiB) |

### 15.3 Implementation (`src/io/biffFormulaText.ts`, hooks in `src/io/biff.ts`)
- **Token walk.** `walkRgce` reproduces `parse_Rgce` for BIFF8 and BIFF5: the `PtgTypes`, `PtgDupes`, `Ptg18` and `Ptg19` sizes, the variable sizes of `PtgStr` and `PtgAttrChoose`, `parsenoop` on unknown tokens, and the tokens SheetJS keeps reading past `cce`.
- **Charging `PtgName`.** At every point SheetJS stringifies a formula (§15.1), each `PtgName` is charged the exact length SheetJS emits, given the current name table: built-in names, `_xlfn.`, unresolved indexes (`SH33TJSNAME`), missing names (`undefined`) and duplicates.
- **Charging `PtgNameX`.** Each `PtgNameX` is charged from a model of the SupBook, ExternName and XTI state. The `get_ixti_raw` path is bounded by twice the SupBook's run bytes plus one; each sheet name has no more characters than the SupBook has bytes.
- **Budgets.**
  - Name text is checked against `maxFormulaCharacters` (**4,000,000**). It is part of the text Stage B counts, so for well-formed formulas this never rejects a workbook Stage B would accept.
  - The token bytes SheetJS re-walks for each `PtgExp` expansion (workbook-wide, exact) are checked against `maxFormulaBytes` (**8,000,000**), as a separate accumulator. The existing per-record budget is unchanged.
  - Stage B is unchanged.
- **`PtgExp` placement.** It is accepted only as the first token of a cell formula, as MS-XLS 2.5.198.58 specifies. Elsewhere (SHRFMLA, ARRAY, NAME, or a later token) the file is rejected, which rules out nested expansion.
- **CONTINUE.** A CONTINUE after NAME, EXTERNNAME or EXTERNSHEET is rejected, because SheetJS would merge it into fields the model reads.
- **Stream tiling.** Substreams are walked in stream order and must tile the stream: no gap after the globals or between substreams. Only zero padding may follow the last substream; SheetJS reads it as empty 0x0000 records.

### 15.4 Results (Stage A estimate vs SheetJS)
| Fixture | Stage A | SheetJS calls | SheetJS characters | Stage B | Time / memory |
|---|---|---|---|---|---|
| 500 × 1,300 `PtgName` (3.9 MB) — reproduction | **rejected at 4,309,500** (13 × 331,500) | **0** | (166,399,500 before the fix) | — | 16 ms total |
| 13 × 1,300 `PtgName` (104 KB) | rejected at 4,309,500 | 0 | (4,326,387 before the fix) | — | — |
| 12 × 1,300 `PtgName` (97 KB) — legitimate near-boundary | accepted, 3,978,000 name characters | 1 | **3,993,588** | accepted | SheetJS 33 ms; +5 MiB in the SheetJS phase, +10 MiB in total (single run) |
| 2 × 1,025 `PtgNameX` external (84 KB) — reproduction | rejected | 0 | (134,348,798 before the fix) | — | 12 ms total |
| 19-level `PtgExp` chain (3.5 KB) | rejected (`PtgExp` in SHRFMLA) | 0 | — | — | — |
| Chain hidden in a gap or tail | rejected (stream tiling) | 0 | — | — | — |

The +23 MiB / 0.42 s figure in §14.3 described that one fixture only; no general memory claim is made here.

**Tests.** `tests/io/biffNames.test.ts` (12 tests) covers:
- the reproductions, each with zero calls;
- exact boundaries: 16 × 1,000 × 250 = 4,000,000 accepted, and the 17th formula rejected at 4,250,000;
- index semantics: 1-based, `_xlfn.`, built-ins, unresolved (`SH33TJSNAME999999`, 17 characters) and duplicates;
- shared-formula dependents, including a dependent in a later sheet;
- `PtgExp` placement, NAME + CONTINUE, gaps and tails, zero padding and add-in names;
- two checks with the real SheetJS.

**Compatibility.**
- 124 accepted corpus XLS files have 7,644 defined names. 26 files have 32,087 formulas that reference names, and 49 files contain SHRFMLA. All are still accepted.
- The full corpus changes in exactly **2 files, both fuzz artefacts**: `poi-fuzz.xls` (one stray byte) and the SHA-1-named `cf9f845e….xls` (scattered garbage). Both are now rejected for non-zero data after the last substream.
- Result: **324/418 XLS and 297/353 XLSX accepted.**

### 15.5 Remaining risks
- **3-D references.** `PtgRef3d` and `PtgArea3d` also print `get_ixti_raw()` sheet names, which can be up to 65,535 characters for an external SupBook. Investigated and addressed in §16.
- **Name text is a lower bound.** Stage A counts name text, not all formula text, so other token text remains bounded only by Stage B.
- **Independent review.** §12–§15 have not been independently reviewed.
- **XLSX and XLS remain NOT ACCEPTED, and `USER_FILE_IMPORT_ENABLED=false` remains mandatory.**

## 16. XLS 3-D reference (`PtgRef3d` / `PtgArea3d`) formula-text accounting — 2026-12-06 (branch-only; not merged)

Scope: the §15.5 open item only. This section is an implementation record by the implementing agent, **not** independent security acceptance.

### 16.1 Source trace (SheetJS 0.20.3)
- `PtgRef3d`: `get_ixti(supbooks, ixti, opts) + "!" + encode_cell_xls(shift_cell_xls(loc, {s:{r:0,c:0}}))`; `PtgArea3d`: `get_ixti(...) + "!" + encode_range_xls(area)`. `stringify_formula()` always shifts by row 0 / column 0, so the reference text depends only on the token bytes.
- `get_ixti()`: `"#REF"` unchanged, otherwise `formula_quote_sheet_name(get_ixti_raw())`: names with a character outside `[\w一-鿿぀-ヿ]` become `"'" + apostrophes doubled + "'"` (up to 2 × length + 2).
- `get_ixti_raw()` (BIFF8): no XTI → `SH33TJSERR1`; internal SupBook → `SheetNames[a]` (or `SH33TJSERR3`) and `":" + SheetNames[b]` when a ≠ b; add-in SupBook → every name joined with `;;`; external SupBook → `rgst[a]` (or `SH33TJSERR4`) and `":" + rgst[b]`; itab −1 → `#REF`. BIFF5: `""` for ixti 0, else the ExternSheet string `XTI[|ixti| − 1]`.
- `parse_SupBook()` reads each `rgst` string's declared count (≤ 65,535) even past the end of the merged record (U+0000 there). `slurp()` merges every `CONTINUE_RT` record, including **ContinueBigName (0x043C)**, which the preflight did not treat as a CONTINUE.
- `PtgRefErr3d` / `PtgAreaErr3d` push the fixed `"#REF!"` (5 characters); not charged, like other fixed-size tokens.

### 16.2 Reproduction at `5ff3866` — **expansion confirmed**
One FORMULA of 40 tokens (PtgRef3d / PtgArea3d alternating, joined by PtgAdd) against an external SupBook whose one sheet name is 65,535 apostrophes (68,608-byte file):

| | Stage A estimate for 3-D text | Stage A | SheetJS calls | SheetJS text | Stage B |
|---|---:|---|---:|---:|---|
| `5ff3866` | 0 | accepted | 1 | 5,243,119 characters (486 ms, +97 MiB) | rejected (`formula-characters`) |
| this change | 5,243,080 (+ 39 `+` = SheetJS text) | **rejected** | **0** | — | — |
| short-name control (`SSSSSSSS`, same 40 tokens) | 520 (+ 39 = 559) | accepted | 1 | 559 characters | accepted |

A SupBook that only declares the 65,535 characters (3 KB file, record ends; or the string carried in a 0x043C record) gave 2,621,719 characters for 40 tokens; with 0x043C not treated as CONTINUE, 80 tokens reached SheetJS (5,243,439 characters) before Stage B. With this change the Stage A estimate equals SheetJS's 3-D text exactly in every measured case.

### 16.3 Implementation (`src/io/biffFormulaText.ts`, hooks in `src/io/biff.ts`)
- `walkRgce()` records each `PtgRef3d` / `PtgArea3d` (incl. 0x5A/0x7A/0x5B/0x7B) with its ixti (unsigned / signed as SheetJS reads them; BIFF5 folded to |ixti|) and its exact reference text (`$` per absolute part, BIFF8 PtgRef3d column wrap below 0x100, the whole-row range form).
- The sheet part is computed exactly: BoundSheet names (`sheetName()` now receives the name), `rgst` strings re-parsed from the SupBook record and its CONTINUE data as `slurp()` merges them (width byte at each boundary, declared count past the end), BIFF5 ExternSheet strings, `"#REF"`, `SH33TJSERR*` and `"undefined"`. An add-in SupBook and an issue-2907 string XTI are charged an upper bound.
- `CONTINUE_RECORDS` now includes 0x043C, so the existing no-CONTINUE-after-length-checked-record rule and CONTINUE-run budgets apply to it.
- PtgName, PtgNameX and PtgExp charging, the 4,000,000-character and 8,000,000-byte limits and the exact Stage B check are unchanged.

### 16.4 Verification
- Focused tests `tests/io/biff3dRefs.test.ts` (7): reproduced workbook rejected at Stage A with value 5,243,080 and zero SheetJS calls; per-token-type boundaries (30 accepted / 31 rejected); declared-but-absent and 0x043C-carried names; internal quoted names (266 × 15,000 accepted / 267 rejected); BIFF5 ExternSheet strings; real SheetJS emits `Sheet1!A1+'It''s Q1'!$B$2+'Sheet1:It''s Q1'!A1:B2+#REF!C3+Data!$1:$3` for the accepted control.
- Local corpus (POI spreadsheet test data): XLS 324/418 and XLSX 297/353 accepted, **no per-file change**; 46 accepted XLS files hold 32,967 formula cells with sheet references.

### 16.5 Remaining risks
- **PtgNameX residual (reproduced here; closed in §17).** The §15 PtgNameX bound for an external SupBook used the SupBook's byte length, but SheetJS emits the declared `rgst` count: a 3 KB file of 80 PtgNameX tokens was estimated at 1,840 characters and produced 5,242,879 in SheetJS before Stage B rejected it.
- **Formula text other than name / 3-D text** is still bounded only by Stage B.
- **Independent review.** §12–§16 have not been independently reviewed.
- **XLSX and XLS remain NOT ACCEPTED, and `USER_FILE_IMPORT_ENABLED=false` remains mandatory.**

## 17. XLS `PtgNameX` fallback accounting — 2026-12-06 (branch-only; not merged)

Scope: the §16.5 PtgNameX residual only. Implementation record by the implementing agent, **not** independent security acceptance.

### 17.1 Source trace (SheetJS 0.20.3, `case 'PtgNameX'`, BIFF8)
- `parse_PtgNameX()` reads `ixti` (u16) and `nameindex` (u32). Unlike the 3-D path, the prefix and name lookups index `supbooks[ixti]` directly (no XTI resolution):
  - prefix: `""` for an add-in SupBook (0x3A01); for an internal SupBook (0x0401) `SheetNames[entry.itab − 1] + "!"` only when the entry has `itab > 0`; otherwise `SheetNames[nameindex − 1] + "!"` (`"undefined!"` when absent);
  - name: `supbooks[ixti][nameindex].Name`, else `supbooks[0][nameindex].Name`.
- **Fallback** (no such entry): `(get_ixti_raw(supbooks, ixti) || "").split(";;")[nameindex − 1]` replaces the prefix when non-empty, otherwise `"SH33TJSERRX"` is appended. `get_ixti_raw()` resolves `supbooks.XTI[ixti]` exactly as for 3-D references (§16.1); the piece is **not** quoted.
- For an external SupBook the piece is `rgst[a]` (or `rgst[a] + ":" + rgst[b]`), with the declared character count even past the merged record end; ContinueBigName (0x043C) data is merged into the SupBook (§16).
- BIFF5 PtgNameX emits `supbooks[|ixti|][nameindex].Name` or `"SH33TJSERRY"` and never calls `get_ixti_raw()` (unchanged).

### 17.2 Reproduction at `50d4053` (real import gate, pinned SheetJS 0.20.3)
3,072-byte BIFF8 file: an external SupBook declaring one 65,535-character `rgst` name with no character data, one XTI, one formula of 80 `PtgNameX(0, 1)` tokens joined by PtgAdd.

| | Stage A estimate | Stage A | SheetJS calls | SheetJS text | Stage B |
|---|---:|---|---:|---:|---|
| `50d4053` | 1,840 | accepted | 1 | 5,242,879 (80 × 65,535 + 79 `+`) | rejected |
| this change | **5,242,800** | **rejected** | **0** | — | — |
| short-name control (`SSSSSSSS`, 80 tokens), `50d4053` | 2,800 | accepted | 1 | 719 (640 name characters) | accepted |
| short-name control, this change | 1,680 | accepted | 1 | 719 (640 name characters) | accepted |

### 17.3 Implementation (`src/io/biffFormulaText.ts`)
- The PtgNameX fallback now resolves `supbooks.XTI[ixti]` through the same XTI list as the 3-D path (BIFF8 triples with signed itabs, issue-2907 string entries) and takes the raw text from the shared `xtiText()` helper: BoundSheet names, `rgst` declared counts re-parsed from the merged SupBook data, `#REF`, `SH33TJSERR*`, `"undefined"`. The charge is `max(raw text, prefix + "SH33TJSERRX")`; a `;;` piece is never longer than the raw text.
- The add-in branch (longest single name), the prefix bound and the direct-name branches are unchanged. The SupBook byte-length bound (`runBytes`) and the unsigned XTI list it used are removed.
- 3-D reference charging is unchanged in result (`ixti8()` now calls the shared helper).

### 17.4 Verification
- New tests in `tests/io/biffNames.test.ts`: the 3,072-byte / 80-token reproduction and its ContinueBigName variant are rejected at Stage A with value 5,242,800 and zero SheetJS calls; the short external name is charged 21 per token (190 × 1,000 tokens accepted, 191 rejected at 4,011,000); with real SheetJS the same 80-token control is accepted and emits 719 characters (640 name characters, charged 1,680).
- Existing PtgNameX, add-in (`EOMONTH`) and 3-D regression tests pass unchanged.

### 17.5 Remaining risks
- **Formula text other than name / 3-D text** is still bounded only by Stage B.
- **Independent review.** §12–§17 have not been independently reviewed.
- **XLSX and XLS remain NOT ACCEPTED, and `USER_FILE_IMPORT_ENABLED=false` remains mandatory.**


## 18. BIFF formula-extra and rendered-text preflight closeout — 2026-12-07 (branch-only; not merged)

Branch: `fix/ptgarray-extras-preflight-20261206`. Latest reviewed source snapshot for this record: `cc77fdd9bfc451eae3f21b6ddc912622ffcce35f`. This implementation record is not an independent security review.

### 18.1 F-01 — PtgArray / PtgExtraArray

- Stage A now follows the pinned SheetJS 0.20.3 `parse_RgbExtra()` behavior after `parse_Rgce()`: for each `PtgArray`, it reads the extra-data column and row dimensions, derives the aggregate element count, and walks every `SerAr` value in token order before SheetJS is called.
- The accepted scalar encodings are checked and accounted for: nil, IEEE-754 number, boolean, error (including SheetJS's 0x25 alias), and BIFF8 XLUnicodeString (empty, SBCS and DBCS). String text length includes surrounding quotes and embedded-quote escaping; array output includes braces, commas and row separators.
- Aggregate array-constant elements are capped at **262,144**. Truncated dimensions, truncated typed values and unsupported value types are rejected as malformed input. The accumulated rendered formula text is charged against the existing **4,000,000-character** budget.
- `PtgMemArea` extra ranges are separately capped and all declared eight-byte range entries must be present before the parser is invoked.
- Regression coverage: maximum dimensions, exact element-budget boundary and overage, all supported SerAr forms, truncated/malformed payloads, scalar/string expansion, array-formula record ordering, and the real pinned SheetJS output. Rejections assert **zero SheetJS calls**.
- With the pinned parser, the accepted 30-element array-constant RPN control emits **7,799 characters**. The aggregate preflight fixture repeats the valid structure across 530 formula records and must reject the aggregate above 4,000,000 characters before SheetJS.

### 18.2 F-02 — rendered BIFF formula text

- Stage A now charges the BIFF formula tokens that SheetJS renders, in addition to the already-covered `PtgName`, `PtgNameX` and 3-D reference paths. The model accounts for operators, parentheses, literals, errors, booleans, numeric literals, fixed and variable function names, argument separators, list/table tokens, array constants and the formula spacing attributes.
- The fixed-function, command-function and argument-count tables are derived from the pinned SheetJS 0.20.3 source and were independently compared in this pass: **725/725** fixed-function name lengths, **809/809** command-function name lengths and **481/481** fixed-function argument counts matched with zero differences.
- `PtgRef` and `PtgArea` are rendered from their BIFF coordinates. `PtgRefN` and `PtgAreaN` are shifted relative to the formula cell by SheetJS; Stage A uses conservative maximum cell/range text lengths for these relative tokens, preventing undercounting after coordinate shifts.
- `PtgExp` expansion is charged against the actual shared-formula target. Nested `PtgExp` references are rejected: only the first token of a cell `FORMULA` may be `PtgExp`; it is not permitted in `NAME`, `SHRFMLA`, `ARRAY`, or later token positions. This matches the model's single-indirection expansion path and blocks nested expansion chains before SheetJS. Array-formula text is charged at the point SheetJS stringifies the array master. Stage A enforces both the **8,000,000 token-byte** expansion ceiling and the **4,000,000 rendered-character** ceiling; Stage B retains the exact output check.
- Regression coverage includes absolute and relative cells/ranges, function tables and separators, PtgStr escaping, PtgAttrSpace, PtgArray text, PtgExp/shared formula expansion, names/XTI and 3-D references. The array-text control is run through the real pinned SheetJS parser.

### 18.3 F-03 — stress measurements added

The following are one-run Linux/Node 24.22.3 RSS measurements in CI, not browser heap guarantees or cross-platform limits:

| Fixture | Verified parser result | Peak RSS above baseline |
|---|---|---:|
| XLSX: 299,999 shared strings + 350,000 cellXfs + 25,000 defined names; 9,651,452 expanded bytes | final shared-string index resolved; 25,000 defined names parsed | **276 MiB** |
| XLSX: 99,960 cells; 983,100 dense slots | counts remained within the Stage-A ceilings | **80–83 MiB** |
| XLS: 262,144 cells at the configured cell ceiling | 262,144 cells parsed | **349 MiB** |
| XLS: 99,841 cells at 335,360 dense slots | dense footprint parsed within the configured ceiling | **189–206 MiB** |
| XLS record-flood fixture | preflight completed / blocked parser work at the configured record ceiling | **293–294 MiB** |
| XLS array-constant fixture | 1,024 rows / 1,024 parsed cells | **110–111 MiB** |

The defined-name, shared-string and style fixtures are now stress-measured together near their respective XML/element limits.

Additional single-run parser RSS measurements on GitHub-hosted Windows and macOS runners (Node v24.22.3; `process.memoryUsage().rss` sampled every 5 ms):

| Fixture | Windows | macOS |
|---|---:|---:|
| XLSX metadata (299,999 shared strings, 350,000 cellXfs, 25,000 defined names) | **266 MiB** | **246 MiB** |
| XLS PtgExtraArray fixture (1,024 rows / 1,024 parsed cells) | **114 MiB** | **117 MiB** |

These are sampled RSS deltas, not OS high-water marks; a transient peak shorter than the 5 ms sampling interval may be missed. Linux continues to use `VmHWM`. CI run: [47735052003](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47735052003).

Historical snapshot for CI run `47735052003`: the individual external-link/people and EXTERNSHEET/XFExt/CompObj stress cases had not yet been added. Those named implementation and measurement gaps were subsequently addressed in §19; this does not mean every SheetJS record handler has been exhaustively fuzzed.

### 18.4 F-04 and acceptance status

- The final cross-platform CI run `47735052003` passed on Linux, Windows and macOS. Parser RSS probes ran on all three operating systems. Browser tests ran 17 on Linux and 16 on each of Windows/macOS; Chromium includes the end-to-end suite, while Firefox and WebKit run compatibility smoke tests. Windows reports 699 passed / 1 skipped unit tests because the POSIX `chmod(000)` unreadable-directory case does not model Windows ACLs; the test runs on Linux/macOS.
- This does **not** measure workbook-import memory inside Firefox or WebKit engines, on mobile devices, or across every OS/browser version. The non-Linux RSS measurement is sampled every 5 ms and may miss shorter peaks.
- No third-party penetration test or formal independent security sign-off has been completed.
- `USER_FILE_IMPORT_ENABLED=false` remains unchanged. Both XLSX and XLS remain **NOT ACCEPTED**; do not merge, deploy, or enable user-file import until independent review and the remaining F-04 platform gaps are addressed or explicitly accepted by the owner.

## 19. F-03 targeted metadata bounds and parser stress closeout — 2026-12-07 (PR branch; not merged)

This section supersedes the historical F-03 gap list in §18.3 for the specifically named paths below. The measurements are implementation evidence from the pinned SheetJS 0.20.3 parser; they are **not** third-party security acceptance, a combined worst-case memory proof, or exhaustive fuzzing.

### 19.1 Pre-SheetJS bounds and regression coverage

- **OOXML people metadata:** Stage A counts `<person>` elements in XML before handing the package to SheetJS. The content-type-selected people part accepts **10,000** records and rejects **10,001** before SheetJS (zero parser calls). The real SheetJS test observes `opts.people` and confirms 10,000 entries were materialized.
- **OOXML external links:** the selected external-link XML part is subject to the existing **8 MiB per-part** XML limit and the package aggregate XML limit. A well-formed 8 MiB part is accepted and parsed by the real pinned parser; a part one byte larger is rejected at Stage A before SheetJS. The pinned XML external-link handler is a no-op, but the package path still inflates and passes the selected bytes to it; the stress run measures that actual path.
- **BIFF EXTERNSHEET:** Stage A validates the declared XTI count against the exact BIFF8 payload extent (`2 + 6 × count`) and caps the aggregate at **100,000 XTI entries**. BIFF5 entries are counted as well. Tests cover exact limit, over-limit rejection before SheetJS, and malformed count/length. The actual-parser fixture contains 100 records × 1,000 XTI entries.
- **BIFF XFExt:** Stage A validates the FRT marker and the exact SheetJS 0.20.3 record framing (`R.r = 12`: 12-byte FRT header followed by the 8-byte XFExt parser header), then checks each extension type, size, and declared count before any extension array is materialized. Aggregate ceilings are **50,000 XFExt records** and **100,000 extension properties**. Tests cover exact limits, overages, truncation, bad sizes and unsupported types. The real-parser fixture contains 50,000 records × 2 properties.
- **OLE CompObj:** Stage A caps the direct-root `CompObj` stream at **1 MiB** before SheetJS. The exact 1 MiB boundary is accepted; 1 MiB + 1 byte is rejected before the parser (zero calls). The accepted boundary fixture is also run through the actual SheetJS XLS parser.

### 19.2 Parser RSS measurements — CI run `47740034739`

Node **v24.22.3**; one isolated fixture per measurement. Linux uses `/proc` `VmHWM`; Windows and macOS use `process.memoryUsage().rss` sampled every 5 ms. Values are peak RSS above the worker baseline, not browser heap deltas or a process-wide memory guarantee.

| Fixture at configured boundary | Linux | Windows | macOS |
|---|---:|---:|---:|
| XLSX metadata: 299,999 shared strings, 350,000 cellXfs, 25,000 defined names | **276 MiB** | **278 MiB** | **295 MiB** |
| XLSX people: 10,000 parsed people objects | **15 MiB** | **18 MiB** | **17 MiB** |
| XLSX external-link XML: 8 MiB selected part | **27 MiB** | **34 MiB** | **32 MiB** |
| XLS PtgExtraArray: 262,144 array elements across 1,024 formulas | **112 MiB** | **118 MiB** | **120 MiB** |
| XLS EXTERNSHEET: 100,000 XTI entries | **77 MiB** | **78 MiB** | **77 MiB** |
| XLS XFExt: 50,000 records / 100,000 extension properties | **130 MiB** | **133 MiB** | **142 MiB** |
| XLS CompObj: 1 MiB stream | **33 MiB** | **37 MiB** | **38 MiB** |

The existing Linux probes in the same run also measured **85 MiB** for an XLSX worksheet at 99,960 cells / 983,100 dense slots; **348 MiB** for 262,144 XLS cells; **205 MiB** for 99,841 XLS cells / 335,360 dense slots; and **293 MiB** for the XLS row-record budget fixture.

These are **separate** tests. The suite does not yet measure every maximum-sized path simultaneously in one workbook/process; the values must not be summed or interpreted as an established total-workbook worst case. The highest individual measurements remain material (for example, 348 MiB on the XLS cell-ceiling fixture and 295 MiB on macOS XLSX metadata). The target deployment's memory budget must therefore be checked before enabling user-file import. Windows/macOS 5 ms sampling may miss shorter transient peaks.

### 19.3 Cross-platform verification

- PR CI run [`47740034739`](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47740034739) completed successfully on the exact tested head `b7bb25c42d693993b5fe1531430394aae990397d`: Linux `verify`, Windows parser/browser smoke, and macOS parser/browser smoke all passed.
- Unit/property suite: **709 passed** on Linux and macOS; **708 passed / 1 skipped** on Windows. The Windows skip is the POSIX `chmod(000)` unreadable-directory case, which does not model Windows ACL behavior; it runs on Linux/macOS.
- Browser suites: **17 passed** on Linux and **16 passed** on each of Windows/macOS. Chromium runs the end-to-end suite; Firefox and WebKit run compatibility smoke tests.
- Production build, network/CSP checks (where configured), and npm dependency audit passed; each OS audit reported **0 vulnerabilities**.

### 19.4 Acceptance state and remaining gates

- F-01 and F-02 are implemented and covered by the Stage-A/real-parser regression tests described in §18.1–§18.2.
- The specifically named F-03 paths (people, external-link XML, EXTERNSHEET, XFExt and CompObj) now have explicit pre-parser bounds, boundary/overage tests where applicable, and individual real-parser stress measurements on Linux, Windows and macOS.
- F-04 is still **partial**: this CI measures the parser in Node on three operating systems, not inside Firefox or WebKit engines, on mobile devices, or across every supported OS/browser version. Firefox/WebKit are compatibility-smoke tested, not parser-memory tested.
- No independent third-party penetration test or formal independent security sign-off has been completed. The review in this PR remains implementation evidence, not approval.
- `USER_FILE_IMPORT_ENABLED=false` remains mandatory. The PR remains Draft and unmerged; do not merge, deploy, or enable untrusted XLS/XLSX imports until an independent security reviewer has reviewed the final diff and the F-04/runtime memory risks have been addressed or explicitly accepted by the owner.



## 20. Latest release-candidate verification — 2026-12-07

This addendum supersedes earlier CI identifiers and RSS values in §§18–19 when describing the latest tested code. The tested implementation head is `95b117816b56049d758283c2d4d417ad61e86809` (PR #22, branch `fix/security-ooxml-parser-parity-20261205`). Documentation changes following this run do not change the tested application code.

### 20.1 Exact-head CI

Both CI workflows completed successfully on that exact implementation head:

- Pull-request validation: [run 47740920464](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47740920464) — Linux `verify`, Windows cross-platform smoke, and macOS cross-platform smoke all succeeded.
- Push validation: [run 47740913985](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47740913985) — all three jobs succeeded again.

| Runner | Unit/property tests | Browser tests | Dependency audit |
|---|---:|---:|---|
| Linux | 709 passed / 709 | 17 passed | 0 vulnerabilities |
| Windows | 708 passed / 1 skipped | 16 passed | 0 vulnerabilities |
| macOS | 709 passed / 709 | 16 passed | 0 vulnerabilities |

The single Windows unit-test skip is the POSIX `chmod(000)` unreadable-directory case, which does not model Windows ACLs; it runs on Linux and macOS. Chromium end-to-end tests ran on Linux. Windows and macOS ran the configured Chromium, Firefox and WebKit browser-smoke projects. These browser tests do not measure workbook-parser memory inside Firefox or WebKit.

The exact-head Linux job also passed typecheck, production build, synthetic detector benchmark, illustrative replica generation/validation, network/CSP guard, parser stress fixtures, and npm audit. The browser reports were uploaded as CI artifacts.

### 20.2 Latest parser RSS measurements

Node **v24.22.3**. Values are peak RSS above the worker baseline. Linux uses process `VmHWM`; Windows/macOS use `process.memoryUsage().rss` sampled every 5 ms. Each fixture was measured separately.

| Parser path at configured limit | Linux | Windows | macOS |
|---|---:|---:|---:|
| XLSX shared strings/styles/defined names metadata | **277 MiB** | **279 MiB** | **288 MiB** |
| XLSX threaded-comment people: 10,000 actual parsed objects | **15 MiB** | **18 MiB** | **15 MiB** |
| XLSX external-link XML: 8 MiB selected part | **27 MiB** | **35 MiB** | **32 MiB** |
| XLSX worksheet: 99,960 cells / 983,100 dense slots | **84 MiB** | — | — |
| XLS: 262,144 cells | **349 MiB** | — | — |
| XLS: 99,841 cells / 335,360 dense slots | **204 MiB** | — | — |
| XLS row-record metadata budget fixture: 335,536 row records | **294 MiB** | — | — |
| XLS unknown-record flood: 349,994 unknown records | **137 MiB** | — | — |
| XLS PtgExtraArray: 262,144 array elements / 1,024 formulas | **114 MiB** | **114 MiB** | **119 MiB** |
| XLS EXTERNSHEET: 100,000 XTI entries | **69 MiB** | **74 MiB** | **77 MiB** |
| XLS XFExt: 50,000 FRT records / 100,000 extension properties | **130 MiB** | **130 MiB** | **139 MiB** |
| XLS CompObj: 1 MiB stream | **33 MiB** | **37 MiB** | **37 MiB** |

These are separate measurements, not a combined worst-case workbook test. They must not be summed or interpreted as an upper bound for simultaneous adversarial inputs. Several individual XLS/XLSX cases still consume substantial process memory, especially the XLS cell-ceiling fixture and the XLSX metadata fixture. The target deployment's memory budget remains a release consideration. Windows/macOS 5 ms sampling can miss shorter transient peaks.

### 20.3 Status after exact-head verification

- F-01 and F-02 remain closed at implementation and automated-test level, not at independent acceptance level.
- The named F-03 cases now have explicit pre-parser bounds, regression tests and actual pinned-parser stress measurements: OOXML people, external-link XML, BIFF EXTERNSHEET, BIFF XFExt and OLE CompObj. The aggregate workbook worst-case and exhaustive handler fuzzing are not claimed.
- F-04 remains partial: there is no parser-memory measurement inside Firefox or WebKit, on mobile devices, or across the full supported browser/OS matrix.
- The repository has no recorded independent third-party penetration-test report or formal security sign-off. The PR has no independent review submission recorded at this checkpoint.
- `USER_FILE_IMPORT_ENABLED=false` remains in force. Built-in illustrative replicas remain on their separate trusted in-app path. The application/repository build and the tested in-app flows are CI-green, but **untrusted user XLS/XLSX import is not accepted for production**.
- PR #22 remains Draft and unmerged. Do not merge, deploy a public import-enabled release, or enable direct user workbook import until an independent security review and runtime-memory assessment have been completed or explicitly accepted by the owner with documented risk acceptance.


### 20.4 Linux Chromium, Firefox and WebKit process-memory measurements — PR CI run `47750632698`

The exact-head Linux PR job ran the production import-gate/SheetJS memory probe in all three Playwright browser engines on Linux x64. The tested versions were Chromium **159.0.8154.6**, Firefox **159.0**, and WebKit **27.2**. Each workload ran three times. The probe records Linux `VmHWM` for matched renderer/content/browser processes, resetting each sampled process high-water mark before import. For Firefox and WebKit, per-process high-water deltas are summed across the detected process group; the number is not total browser/system memory and does not include unrelated browser/GPU/network processes unless they match the process selector.

| Browser | Workload | Import time (three runs) | Peak over matched-process baseline | Baseline → summed peak HWM |
|---|---|---:|---:|---:|
| Chromium | XLSX: 99,960 cells / 983,100 dense slots | 584–628 ms | **84 MiB** | 172–173 → 256–257 MiB |
| Chromium | XLS: 262,144 cells | 531–542 ms | **194 MiB** | 184–185 → 378 MiB |
| Chromium | XLS: 99,841 cells / 335,360 dense slots | 211–221 ms | **105 MiB** | 176 → 281 MiB |
| Firefox | XLSX: 99,960 cells / 983,100 dense slots | 505–511 ms | **109–110 MiB** | 504–507 → 615–617 MiB |
| Firefox | XLS: 262,144 cells | 699–701 ms | **199–200 MiB** | 520–522 → 719–721 MiB |
| Firefox | XLS: 99,841 cells / 335,360 dense slots | 270–285 ms | **105–106 MiB** | 505 → 610–611 MiB |
| WebKit | XLSX: 99,960 cells / 983,100 dense slots | 641–656 ms | **169–176 MiB** | 554–566 → 730–735 MiB |
| WebKit | XLS: 262,144 cells | 475–485 ms | **263–271 MiB** | 592–594 → 856–865 MiB |
| WebKit | XLS: 99,841 cells / 335,360 dense slots | 209–222 ms | **117–124 MiB** | 573–574 → 690–698 MiB |

All 27 browser/workload samples reset the measured high-water marks and returned a successful parsed model. Firefox sampled six matching content processes; WebKit sampled three matched browser/content processes; Chromium sampled one renderer. These figures are process-group evidence for the tested Linux/CI image only. They do **not** establish memory safety on Windows/macOS browser processes, mobile devices, other browser versions, or low-memory user hardware. The WebKit maximum-XLS case is especially material: its matched-process peak HWM sum reached **865 MiB**.

### 20.5 Combined single-workbook resource-envelope probes — PR CI run `47750632698`

The same Linux job ran two separate combined-workbook fixtures through the pre-SheetJS guards and the pinned SheetJS **0.20.3** parser. These are deliberately high-load evidence fixtures, not examples of supported arbitrary user workbooks and not a universal upper bound.

**Combined XLSX/OOXML fixture**

- One XLSX package contained **99,960 worksheet cells / 983,100 dense slots**, **200,000 shared strings**, **250,000 cellXfs**, **25,000 defined names**, **10,000 threaded-comment people records**, and an **8 MiB** external-link XML part.
- ZIP file size: **1,174,165 bytes**. Sum of the generated XML parts: **19,127,125 bytes**; Stage A plus parser reported **19,127,197 expanded bytes**.
- SheetJS parsed the worksheet, resolved the last shared-string value, observed 25,000 defined names, and materialized 10,000 people entries. The preflight counts were exactly 99,960 cells and 983,100 dense slots.
- Node v24.22.3 Linux `VmHWM`: baseline **145 MiB**, peak **408 MiB**, increase **262 MiB**.

**Combined XLS/BIFF + CFB fixture**

- One BIFF8 workbook contained **262,144 worksheet cells**, including 1,024 FORMULA records with **262,144 PtgExtraArray scalar elements**, **100,000 EXTERNSHEET XTI entries**, **50,000 XFExt records / 100,000 extension properties**, and a direct-root **1 MiB CompObj** stream.
- CFB file size: **10,631,680 bytes**; Workbook stream: **9,498,044 bytes**; estimated BIFF record count: **312,252**, below the configured 350,000 record limit.
- SheetJS parsed 262,144 cells over 65,536 rows and a 262,144-slot dense footprint; preflight passed the configured BIFF cell/dense limits.
- Node v24.22.3 Linux `VmHWM`: baseline **152 MiB**, peak **649 MiB**, increase **497 MiB**.

These probes combine selected high-cost paths that were previously measured only in separate fixtures. They still do **not** combine every possible maximum-sized path or every BIFF/CFB/OOXML parser handler in one workbook; they do not prove an exhaustive adversarial worst-case memory ceiling. Notably, the browser-process measurements are separate from these Node combined-workbook probes.

### 20.6 Current verification and acceptance boundary

- Exact PR head tested: `e9e223acdc61fdc2a588adad7484b15e9711830a`. The PR Linux job [47750632698](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47750632698) passed typecheck, **709/709** unit/property tests, benchmark, replica generation, production build, network/CSP guard, all individual parser stress fixtures, both combined-workbook probes, **19/19** Playwright tests including memory runs in Chromium/Firefox/WebKit, and `npm audit` with **0 vulnerabilities**.
- The Windows and macOS cross-platform jobs in the same PR workflow [47750632698](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47750632698) also completed successfully. macOS passed **709/709** unit/property tests; Windows passed **708** with one POSIX-only permission test skipped. Both passed their configured parser-RSS fixtures, production build, **16** browser-smoke tests and dependency audit (**0 vulnerabilities**). The three Linux-only browser-process memory probes are intentionally skipped on Windows/macOS because the measurement reads Linux `/proc`; parser-RSS probes still ran on those OSes.
- The combined XLSX fixture's measured **+262 MiB** and combined XLS fixture's **+497 MiB** demonstrate non-trivial additional memory when selected paths coexist. Browser process groups also vary materially by engine, with WebKit's maximum-XLS sample reaching a summed peak HWM of **865 MiB**.
- F-04 therefore remains **partial**: Windows/macOS browser-process memory, Firefox/WebKit on other OSes, mobile devices, target-device low-memory behavior and broader supported browser/OS versions have not been measured.
- The two combined fixtures improve evidence but are not a comprehensive all-limits workbook proof or formal resource budget.
- No third-party penetration-test report or formal independent security sign-off is recorded. Automated implementation tests are not independent security approval.
- `USER_FILE_IMPORT_ENABLED=false` remains mandatory. Built-in illustrative replicas continue on their separate trusted in-app path. User-supplied XLS/XLSX import remains **NOT ACCEPTED for production**. PR #22 remains Draft and unmerged. Do not deploy an import-enabled release or enable untrusted imports until an independent security review and documented deployment-memory risk assessment have been completed or explicitly accepted by the owner.

## 21. Claude audit findings — targeted BIFF RPN remediation and build guard — 2026-12-07

**Baseline:** read-only audit report for PR #22 at `b323a7329a2e2e78415d16fa724605035744ca03`. The report found F-1: the Stage A formula-text estimator did not model RPN stack consumption, allowing malformed BIFF operator streams to make SheetJS stringify missing operands as `undefined`. The report also recommended a CI guard ensuring the test-only memory probe worker cannot leak into the production bundle.

### 21.1 F-1 — pre-SheetJS RPN stack validation (implemented; targeted CI-verified)
- `walkRgce()` now tracks the formula expression stack as SheetJS 0.20.3 does.
- Binary operators (including intersection, union and range), unary operators, `PtgAttrSum`, fixed-arity `PtgFunc` and variable-arity `PtgFuncVar` are checked before they consume operands.
- An operation that would pop more values than are present throws `InvalidArchive` during Stage A, before SheetJS is called.
- Stack-producing tokens include scalar constants, `PtgExp`, names, references, error references and `PtgList`.
- No final stack-depth requirement is imposed; this change rejects underflow only and does not attempt to enforce a stricter formula grammar than SheetJS.

### 21.2 Regression coverage (implemented; targeted CI-verified)
- Added zero-SheetJS-call tests for `PtgAdd`, `PtgUnion`, repeated addition after one operand, unary operators, parentheses, `PtgAttrSum`, fixed-arity and variable-arity function underflow.
- Added fixed- and variable-arity zero-argument function controls (`NOW()` followed by `+1`) and an import test for an XLS workbook actually written by the pinned SheetJS version with the `NOW()+1` formula.
- Added balanced binary/function controls and an XLS formula workbook written by the pinned SheetJS version.
- The existing POI corpus and full suite must pass before this remediation is considered validated. The corpus is not committed to the repository.

### 21.3 Test-only probe worker exclusion (implemented; targeted CI-verified)
- The browser memory probe now emits a unique test-only sentinel, and its Playwright handshake checks that exact sentinel.
- The production build guard scans `dist/` and fails if the sentinel is present.
- Added tests for both a clean production output directory and a deliberate sentinel leak.

### 21.4 Earlier exact-code-head CI verification — 2026-12-07

The implementation under test is exact code commit `acbadf825b0c956f055d0b9118bf470598e45531` (the documentation-only follow-up does not change application or test code).

- GitHub Actions CI **push** run [47764175095](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47764175095): verify, Windows smoke and macOS smoke all succeeded.
- GitHub Actions CI **pull request** run [47764182903](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47764182903): verify, Windows smoke and macOS smoke all succeeded.
- CodeQL **push** run [47764175129](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47764175129) and **pull request** run [47764183018](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47764183018): both succeeded.
- Linux PR verification: typecheck, build, network/CSP guard, benchmark, replica validation, memory probes, **38/38 test files; 716/716 tests; 19/19 Playwright tests**; dependency audit reported **0 vulnerabilities** in the packages it can see.
- Windows PR smoke: **38/38 test files; 715 passed, 1 skipped** (POSIX-only permission test); **16/16 browser smoke tests**; dependency audit reported 0 vulnerabilities.
- macOS PR smoke: **38/38 test files; 716/716 tests**; **16/16 browser smoke tests**; dependency audit reported 0 vulnerabilities.
- The production build guard now also passes with the test-only worker sentinel absent, and its new negative test rejects a deliberately inserted sentinel.

**Limits of this evidence:** this validates the committed regression tests and the selected CI environments only. The 771-file Apache POI compatibility corpus was not available to these GitHub workflows and was not re-run in this pass. npm audit does not inventory the separately pinned SheetJS tarball, so its 0-vulnerability result does not cover SheetJS advisories. No mobile/low-memory-device memory test or independent human/third-party security review has been completed.

### 21.5 Latest exact-head verification — 2026-12-07 (head `ad123cde960b785c2bb63a743e011ecf81980d2b`)

This is the current PR head and supersedes the earlier exact-head snapshots above for the code and tests that now exist.

- The latest source change fixes RPN accounting for zero-argument `PtgFunc` and `PtgFuncVar`: even when the token consumes zero operands, it pushes one formula value. Regression coverage includes both token forms followed by addition and a real XLS workbook written by the pinned SheetJS version containing `NOW()+1`.
- PR CI run [47766962083](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47766962083) completed successfully on this exact head: all three jobs (Linux verify, Windows smoke, macOS smoke) succeeded.
- **Linux:** 38/38 test files; **718/718** unit/property tests; **19/19** Playwright tests; production build, benchmark, generated replica validation, network/CSP guard, parser and combined-workbook stress steps passed.
- **Windows:** 38/38 test files; **717 passed / 1 skipped** (the POSIX-only permission test); **16 Playwright tests passed / 3 Linux-only process-memory probes skipped**; production build, parser-RSS fixtures and dependency audit passed.
- **macOS:** 38/38 test files; **718/718** unit/property tests; **16 Playwright tests passed / 3 Linux-only process-memory probes skipped**; production build, parser-RSS fixtures and dependency audit passed.
- `npm audit --audit-level=moderate` reported **0 vulnerabilities** on all three runners. This result does **not** include the separately pinned SheetJS 0.20.3 tarball fetched directly from the official CDN; its URL and SHA-512 integrity are pinned in the lockfile, but the tarball is outside the package inventory reported by npm audit.
- PR CodeQL run [47766962063](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47766962063) completed successfully. A successful analysis workflow/SARIF upload is not proof that there are zero code-scanning alerts; findings must be reviewed in the repository's Security → Code scanning view before any security acceptance.

### 21.6 Acceptance status
This is a focused remediation, not a security acceptance. The reported browser-memory gaps (mobile/low-memory devices, Firefox/WebKit and non-Linux environments), the remaining unverified parser paths, the unavailable 771-file Apache POI compatibility corpus, and the need for a genuinely independent security review remain open. `USER_FILE_IMPORT_ENABLED=false` remains mandatory. PR #22 remains Draft and unmerged; no import-enabled deployment is authorized by these CI results.

## 22. Internal technical closeout — PHE demo, worker transport, Markdown exports and exact-head verification (2026-12-07)

**Review classification:** a fresh internal source-level review by ChatGPT, separate from the preceding implementation notes. This is not a third-party penetration test, an external security certification, or an assertion that all possible workbook inputs are safe.

### 22.1 Additional findings and changes

- **PHE illustrative replica memory:** `buildPHEReplica()` now emits only the three columns required for the key-based truncation demonstration (`TestId`, `SpecimenDate`, `Region`) and appends CSV rows while generating each record. It no longer retains a second 81k-row tuple array. The XLS retains the 65,536-row BIFF8 boundary; the CSV retains 15,841 additional source records. `scripts/makeReplicas.ts` validates the exact CSV record count, trailing newline, contiguous key sequence and first missing key, and runs the generated XLS through `validateXls()` before writing the artifact.
- **Worker request reliability:** `WorkerClient.request()` catches synchronous `postMessage`/structured-clone errors, clears the pending request, restores `ready` and reports a retryable typed error. Worker initialization sends are also guarded and use the existing one-retry startup path. Two regression cases cover request-send failure followed by a successful request, and init-send failure followed by worker recreation.
- **Markdown report integrity:** suggested formulas now use inline-code delimiters longer than any backtick run in workbook-derived text. Evidence JSON uses an adaptive fence, preventing workbook-derived strings from breaking the report's code block. Two regression cases cover hostile backtick runs and markup-like evidence text.
- **Release metadata:** the root version in `package.json` and `package-lock.json` now matches `APP_VERSION=1.0.0`. This was metadata alignment; no runtime package was added.

### 22.2 Exact implementation-head validation

Tested implementation head: `799b6688c9592a43ceb6913eff363a037e463a22`.

- PR CI [47775874004](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47775874004) and push CI [47775866908](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47775866908) completed successfully on Linux, Windows and macOS.
- **Linux:** 39/39 test files; **722/722** unit/property tests; **19/19** Playwright tests; production build, benchmark, generated replica validation, network/CSP guard, parser and combined-workbook stress steps, and npm audit passed.
- **Windows:** 39/39 test files; **721 passed / 1 skipped** (the POSIX-only unreadable-directory test); **16** browser smoke tests passed and **3** Linux-only process-memory probes skipped; parser-RSS fixtures, production build and npm audit passed.
- **macOS:** 39/39 test files; **722/722** unit/property tests; **16** browser smoke tests passed and **3** Linux-only process-memory probes skipped; parser-RSS fixtures, production build and npm audit passed.
- `npm audit --audit-level=moderate` reported **0 vulnerabilities** on all three runners. This statement covers only npm's audited package inventory, not the separately resolved SheetJS CDN tarball.
- PR CodeQL [47775874089](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47775874089) and push CodeQL [47775866899](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47775866899) completed successfully. SARIF analysis success does not establish that the alert inventory is empty; the connected GitHub integration did not expose the full repository alert list in this review.

### 22.3 Release disposition and residual acceptance gates

- `USER_FILE_IMPORT_ENABLED=false` remains a hard gate in both the UI and `importWorkbook()`. The guard executes before byte inspection and before SheetJS. Internal illustrative replicas use the separate trusted in-app path. CSV source comparison remains local and bounded.
- **Ready for the explicitly supported v1.0.0 browser-demo scope:** static Pages app, local worker, internal replicas, fix preview, exports and bounded CSV comparison.
- **Not accepted for arbitrary user-supplied XLS/XLSX ingestion:** the 771-file Apache POI compatibility corpus was unavailable and was not executed; browser-process memory on mobile/low-memory devices and across the full Windows/macOS browser matrix remains unmeasured; the target deployment resource budget has not been validated against all combined worst cases; and no external penetration-test report or independent third-party security sign-off is recorded.
- The local review cannot self-issue third-party approval. Do not turn on user XLS/XLSX import or market that capability as production-supported until the remaining gates are completed or explicitly accepted by the owner in a separate, documented risk-acceptance decision.


## 23. User workbook import acceptance — 2026-12-07

**Disposition:** the previously documented import-disabled 1.0.0 baseline remains unchanged on `main`. PR #23 adds a separately tested 1.1.0 candidate that enables direct user-file imports on its isolated branch. This section supersedes the earlier *current-state* statements in §§21.6 and 22.3; those sections remain as historical snapshots of the earlier release state.

### 23.1 Delivered import path

- Added a native file picker and drag-and-drop surface for `.xlsx` and `.xls`, with a 25 MiB file-size ceiling and zero-byte / extension checks before the worker request.
- The browser reads the selected `File` into an `ArrayBuffer` and transfers the bytes to the same-origin Web Worker. No server endpoint, file upload, telemetry, or persistent browser storage is involved.
- The actual file bytes are validated before the pinned SheetJS parser is called: ZIP/OOXML package structure and relationships for XLSX; CFB directory/FAT/mini-stream and BIFF5/BIFF8 framing, workbook/sheet references, metadata and formula/resource budgets for XLS.
- File analysis results feed the existing workbook model, findings list, fix-preview overlay and JSON/Markdown export paths. The original file is not modified.
- VBA/macros, encrypted/password-protected workbooks, XLSB, ODS, BIFF versions outside the implemented subset, and unsupported workbook structures remain outside the supported scope. Unimplemented formulas and workbook features are marked Unsupported; the engine does not invent results.

### 23.2 Exact-head CI evidence for the import implementation

Implementation head tested: `345855808e00351377e9942d280c82c186c95142` (the later 1.1.0 changes at the time this section was written are version/documentation updates; CI is rerun after those commits).

- Linux verify, CI run [47829465600](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47829465600): **39/39 test files; 725/725 unit/property tests; 20/20 Playwright tests**. Production build, TypeScript checks, synthetic benchmark, replica generation/validation, CSP/network guard, parser stress fixtures, XLS and XLSX memory probes, and dependency audit all passed. The end-to-end flow imported both an XLSX and legacy XLS sample, reset the worker between the files, and separately rejected invalid bytes with an Excel extension.
- Windows smoke, same CI run: **39/39 test files; 724 passed / 1 skipped** (one platform-specific test); **17 browser-smoke tests passed / 3 Linux-only memory probes skipped**. Parser resource probes, build and dependency audit passed.
- The macOS job was queued after Linux and Windows completed; it was not yet complete when this section was first written. Do not treat this snapshot as macOS verification.
- CodeQL workflow [47829465217](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47829465217) completed successfully. This records successful analysis execution; it is not proof that the code-scanning alert inventory is empty.
- `npm audit --audit-level=moderate` reported **0 vulnerabilities** in the npm inventory on Linux and Windows. The separately pinned SheetJS tarball from the official CDN is outside that inventory; its exact version and integrity remain pinned in the lockfile.

### 23.3 Pinned Apache POI XLS/XLSX corpus

Workflow [47829465332](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47829465332) used Apache POI's `test-data/spreadsheet` directory at pinned revision `2e87c6f045a251a5687016b3d1726ff55996195b`. The runner verified the expected set of **771** `.xls` / `.xlsx` files and exercised the same Stage-A, pinned SheetJS, and workbook-model path used by direct imports (with only the release flag bypassed for this test harness).

- **623 accepted; 148 rejected** on implementation head `b90c80969abcf1dce2516f4c64eb7a6110caa0d4`, workflow [47848083060](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47848083060).
- Rejections: **82 invalid-archive**, **10 resource-limit**, **55 unsupported-file**, **1 parse-failure**.
- Of the unsupported cases, **49** are legacy XLS files containing the reserved `_VBA_PROJECT_CUR` CFB storage (VBA projects), **one** is a BIFF macro/VBA sheet, and **five** are other unsupported/non-Excel containers. The explicit regression controls `SimpleMacro.xls` and `SquareMacro.xls` must reject as `unsupported-file`; the workflow fails if either is accepted.
- The corpus deliberately contains fuzz/failure cases, damaged archives and containers, malformed XML/BIFF/CFB samples, nonstandard legacy workbooks, encrypted and macro-enabled files, and stress examples. Therefore 623/771 is a result for this pinned mixed test corpus, not a percentage estimate of ordinary Excel-file compatibility.
- Some valid-looking edge cases are conservatively rejected when the XML includes constructs that could create a parser differential, when legacy VBA/macro structures are present, or when older BIFF records are outside the implemented subset. These are compatibility limitations, not a reason to remove pre-parser protections without a source-backed fix.
- Peak Node process RSS in this corpus run was **338,161,664 bytes (~322.5 MiB)**; the largest individual input was **4,746,305 bytes (~4.53 MB)**. The corpus runner processed files sequentially and released each input before proceeding.

### 23.4 Browser memory observations

Linux browser-process measurements ran three repetitions at selected preflight ceilings. The figures below are the maximum observed increase above the corresponding browser-process baseline, not the total process footprint:

| Workload | Chromium | Firefox | WebKit |
|---|---:|---:|---:|
| XLSX: 99,960 cells / 983,100 dense slots | +82 MiB | +109 MiB | +178 MiB |
| XLS: 262,144 cells (cell ceiling) | +194 MiB | +202 MiB | +275 MiB |
| XLS: 99,841 cells / 335,360 dense slots | +105 MiB | +105 MiB | +124 MiB |

The first workload imported in about 0.9–1.0 seconds; the largest XLS workload in about 0.7–1.1 seconds on the Linux CI runner. These are synthetic stress fixtures, not user-facing performance guarantees. Windows/macOS browser smoke coverage does not provide equivalent process-memory measurements. No Android/iOS or low-memory-device memory run has been completed.

### 23.5 SheetJS advisory scope

The project pins SheetJS CE **0.20.3** from the official CDN with SHA-512 integrity. The official CDN currently lists 0.20.3 as its current release. The published CE advisories state that CVE-2023-30533 affects versions through 0.19.2 (fixed in 0.19.3) and CVE-2024-22363 affects versions through 0.20.1 (fixed in 0.20.2 or later). The pinned 0.20.3 version is beyond both affected ranges; this manual version check is separate from `npm audit`, which does not inventory the direct CDN tarball. See:
- https://cdn.sheetjs.com/
- https://cdn.sheetjs.com/advisories/CVE-2023-30533
- https://cdn.sheetjs.com/advisories/CVE-2024-22363

### 23.6 Residual acceptance and owner device smoke test

- No independent third-party penetration test, external certification, or complete review of the repository's code-scanning alert inventory is claimed. The evidence here is an internal source review, targeted tests, CI, pinned-parser stress runs and CodeQL workflow execution.
- **Owner device smoke test:** after the 1.1.0 build is deployed, open it on the target Android/desktop browser; import one ordinary XLSX and one ordinary XLS; verify sheets, values, findings, and a JSON or Markdown export; start a new analysis; then verify that a renamed non-Excel file and an oversized file are rejected with a visible error. Observe whether the browser tab remains responsive during import. Start with modest workbooks; do not begin by testing a workbook near the 25 MiB or cell-count ceiling.
- This device check is the remaining practical confirmation for the target phone. It does not replace the automated parser/resource controls, and a successful smoke test on one device does not establish performance on all mobile devices.
- PR #23 remains isolated from `main` while the exact-head cross-platform matrix and documentation/version commit are being completed. The Pages workflow deploys only from `main`; the draft branch is not a public preview.
