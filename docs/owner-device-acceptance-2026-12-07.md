# EXORCELL 1.1.0 — owner-device acceptance record

**Date:** 2026-12-07  
**Application:** EXORCELL 1.1.0  
**Live URL:** https://brah4614-lab.github.io/EXORCELL/  
**Merged main commit:** `7f13cce54ece4fe88527e1bf70295f47971fd781`  
**Pull request:** [#23 — EXORCELL 1.1.0 local XLS/XLSX import](https://github.com/brah4614-Lab/EXORCELL/pull/23)

## Scope and evidence

The project owner performed the manual smoke test on a physical phone using the published application. This record is based on the owner's screenshots and the JSON reports uploaded in this conversation. The exact phone model, OS version and browser version were not recorded; no wider device certification is implied.

The owner used two small, synthetic workbooks created specifically for this acceptance test:

| Fixture | Container | SHA-256 |
|---|---|---|
| `EXORCELL_test_data.xlsx` | XLSX | `0546484607fd8392e5cd5248429d9657526bcbc31d25f369f469ef0d89eb9b50` |
| `EXORCELL_test_data.xls` | XLS / BIFF8 | `312439eef57e29b406d7e72909faeb8285c2f98ef9905ea3d560a46bd2c5c6b1` |

Both contain synthetic `Sales` data with two intentional issues:

- `Sales!E6`: `=C6*D7` breaks the surrounding copied-formula pattern; expected `=C6*D6`.
- `Sales!E10`: `=SUM(E2:E8)` omits populated cell `E9`; expected range `E2:E9`.

## Manual results

| Test | XLSX | XLS |
|---|---|---|
| Import into the published app | Passed | Passed |
| Imposter Cell at E6 | HIGH, detected | HIGH, detected |
| Range Ghost at E10 | HIGH, detected | MEDIUM, detected |
| Evaluator calibration | 100%; 10 cells checked; 0 unsupported | 100%; 9 cells checked; 0 unsupported |
| E6 non-destructive fix preview | Passed | Passed |
| E10 non-destructive fix preview | Passed | Passed |
| JSON export | Downloaded and report inspected | Downloaded and report inspected |

### Formula and impact evidence

- **E6 preview:** `=C6*D7 → =C6*D6`; cached/displayed impact in the preview: `182 → 154`.
- **E10 preview:** `=SUM(E2:E8) → =SUM(E2:E9)`; result: `1162 → 1316`.
- When previewing E6, the dependent E10 result recalculated from `1162` to `1134` while E10's formula remained unchanged. This is expected because only E6 was overridden in that preview.
- The JSON reports identify E9 as the omitted cell, with value `154`, and record the proposed range and before/after results.

### Why XLS Range Ghost is MEDIUM

The XLS fixture stores `C10` as a numeric value rather than as a sibling aggregate formula. The XLSX fixture has `C10 = SUM(C2:C9)`, which is a parallel aggregate covering its data block. The detector's sibling corroboration therefore raises XLSX Range Ghost to HIGH, while the XLS result remains MEDIUM. Both formats detected the same missing cell and suggested the same corrected range. This difference is expected from the fixture structure; it is not a parser failure.

### Invalid-input handling

The owner also selected `EXORCELL_invalid_test.xlsx`, a deliberately non-Excel file carrying an XLSX extension. The app rejected it with a visible message stating that it was not an Excel workbook. This is a successful negative test.

### Local processing and report integrity

- The live UI displayed its local-processing / no-upload status during the tests.
- Both exported JSON reports state `processedLocally: true`, identify app version `1.1.0`, and record the imported container, file hash, detectors, calibration and findings.
- The reports were uploaded by the owner and inspected in this conversation. Their content matches the visible findings and previews.

## Acceptance disposition

**Passed for the tested phone/browser and these small synthetic XLSX/XLS workbooks:** file selection/import, parsing, workbook display, detector execution, findings/evidence, calibration, non-destructive fix previews, JSON report export and visible rejection of invalid workbook bytes.

This is a targeted owner-device smoke test, not a mobile performance guarantee, formal security certification or full compatibility claim.

## Not yet manually verified / residual boundaries

- The owner has not supplied evidence of a manual Markdown export test. JSON export is verified; Markdown export remains unverified on the phone.
- An oversized-file rejection test was not performed on the phone.
- No near-limit or large workbook was tested on the phone. Browser-process memory measurements in CI were performed on Linux only; mobile/low-memory performance remains unmeasured.
- This one-device result does not certify other Android/iOS devices, browsers, or memory profiles.
- No independent third-party penetration test or external security certification is claimed.
- The connected GitHub integration did not expose the complete CodeQL alert inventory; CodeQL workflow success is not an assertion of zero alerts.
- The latest macOS cross-platform smoke job was re-queued after an earlier cancelled/queued attempt. At the time this record was saved, the macOS job was still queued; no macOS pass is claimed.

## Release verification references

- GitHub Pages build and deployment succeeded: [run 47861594283](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47861594283).
- Linux verification and Windows cross-platform smoke passed; macOS remained queued in CI: [run 47861593918](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47861593918).
- CodeQL workflow succeeded: [run 47861594107](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47861594107).
- Pinned Apache POI corpus run: [run 47850600951](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47850600951), 771 mixed corpus cases: 623 accepted, 148 rejected. This ratio is not an estimate of ordinary workbook compatibility.
