# EXORCELL — Internal technical review and closeout

**Review date:** 2026-12-07
**Project:** `brah4614-Lab/EXORCELL`
**Reviewed implementation head:** `799b6688c9592a43ceb6913eff363a037e463a22`
**Application/package version:** `1.0.0`

## Review classification

This is a fresh internal source-level review performed by ChatGPT under the owner's authorization. It is separate from the preceding implementation notes and focuses on code paths, trust boundaries, parser guards, browser execution, worker lifecycle, exports and current CI evidence. It is **not** an independent third-party penetration test, certification, or formal external security sign-off.

## Scope examined

- Untrusted file-ingestion gate and worker message routing.
- ZIP/OOXML package boundaries, XML scanning, resource limits and SheetJS hand-off.
- CFB/BIFF structure checks, BIFF formula/RPN estimation and parser metadata limits.
- CSV source-comparison parsing and row/key equivalence.
- Browser CSP, network-silence guards, local worker, UI rendering and report exports.
- Worker lifecycle, cancellation, startup retries and synchronous message-send failures.
- PHE/RR replica generation, key-prefix semantics and output validation.
- Dependency versions, lockfile integrity, CI workflows and CodeQL workflow scope.

## Changes made in this closeout pass

1. **PHE replica:** removed the redundant 81k-row tuple collection, reduced the XLS replica to the three required columns, and validated the source CSV's exact record count, contiguous keys, strict-prefix truncation boundary and BIFF8 preflight.
2. **Worker reliability:** recovered from synchronous `postMessage`/structured-clone failures by clearing pending state and returning the client to `ready`; guarded the worker init send and reused the startup retry path. Added regression cases.
3. **Report integrity:** made Markdown formula code spans and evidence fences adapt to workbook-derived backtick runs. Added hostile-string regression cases.
4. **Release metadata:** aligned `package.json` and `package-lock.json` root version `1.0.0` with the app's `APP_VERSION=1.0.0`.

## Verification

- Exact-head PR CI: [47775874004](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47775874004).
- Exact-head push CI: [47775866908](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47775866908).
- Exact-head PR CodeQL: [47775874089](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47775874089).
- Exact-head push CodeQL: [47775866899](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47775866899).

Both CI workflows completed successfully across Linux, Windows and macOS. Linux passed 722/722 unit/property tests and 19/19 Playwright tests. macOS passed 722/722 tests and 16 browser-smoke tests; Windows passed 721 tests with one POSIX-only test skipped and 16 browser-smoke tests. Three `/proc`-based browser-memory probes are Linux-only and are skipped on Windows/macOS. All platform dependency audits reported zero vulnerabilities in the packages audited by npm.

## Release boundary

**Approved scope:** EXORCELL v1.0.0 as a static browser demo with local analysis worker, internally generated illustrative replicas, non-destructive fix preview, exports and bounded local CSV source comparison.

**Not approved:** direct ingestion of arbitrary user-supplied XLS/XLSX files. `USER_FILE_IMPORT_ENABLED=false` remains enforced before byte inspection and before SheetJS invocation.

## Remaining risks / evidence gaps

- The 771-file Apache POI compatibility corpus was unavailable to these CI workflows and was not run.
- Browser-process memory is not measured on mobile/low-memory devices or across the full supported Windows/macOS browser matrix.
- The combined resource fixtures are selected high-load cases, not an exhaustive all-maxima memory proof or a formally validated deployment memory budget.
- npm audit does not inventory the separately pinned SheetJS 0.20.3 CDN tarball. The tarball's URL and SHA-512 integrity are locked; the two published SheetJS CE advisories' fixed-version thresholds are below 0.20.3, but this is a separate advisory check rather than npm audit coverage.
- CodeQL workflows completed and uploaded SARIF successfully, but the connected GitHub integration did not expose the complete repository code-scanning alert inventory. A successful SARIF upload is not a zero-alert attestation.
- No independent third-party penetration-test report or formal external security sign-off is recorded.

## Decision

Merge/release is appropriate only for the explicitly supported local browser-demo scope, with direct XLS/XLSX import still disabled. This internal review cannot replace an external security assessment. Keep the user-file import gate closed until the remaining evidence gaps are completed or the owner separately documents explicit risk acceptance.
