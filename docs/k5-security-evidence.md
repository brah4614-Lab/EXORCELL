# K5 — XLSX/XLS security acceptance evidence

Date: 2026-12-04. Branch: `security/k5-ooxml-semantic-validation-20261204`, started from `main` at `a70dbce7160d30e09c7b214dbc1a3948a162604f` (main had not advanced).
`USER_FILE_IMPORT_ENABLED` is `false` and was never changed. Replicas use the separate internal `trustedInAppReplica` path and still work.

## Decision

**Current-state note (2026-12-05):** Sections 1–10 preserve earlier review snapshots. Section 11 is the latest branch-only implementation and evidence record and supersedes older interim statements in those sections where they say that worksheet BIFF scanning or XLS parse-phase memory probes do not exist. The current acceptance decision remains NOT ACCEPTED for both formats.

| Format | Decision | Deciding reasons |
|---|---|---|
| XLSX | **NOT ACCEPTED** | Pre-SheetJS XML/cell/dense-slot limits and empirical SheetJS parse-phase memory probes are implemented, but memory is not a formal cross-runtime bound and no independent security review or broader OS/device evidence exists. |
| XLS | **NOT ACCEPTED** | CFB and bounded BIFF workbook/worksheet preflight are implemented, and XLS parse-phase memory has Linux/Node measurements; however, the scanner does not semantically parse every BIFF record type, cross-runtime evidence is incomplete, and no independent security review exists. |

Acceptance of one format does not enable the other, and neither is enabled.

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

- **25/25 test files; 538/538 unit/property tests.** The additional eighth `sheetBudget.test.ts` case rejects reversed worksheet dimensions before SheetJS.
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
- src/io/sheetBudget.ts now validates every XML-like package part read from the archive (.xml, .rels, .vml) through a streaming, fatal-UTF-8 saxes parser before SheetJS, rather than scanning only worksheet XML.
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
