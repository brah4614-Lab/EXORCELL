# EXORCELL r2.6 Independent Engineering Review

**Date:** 2026-11-30  
**Reviewed commit:** 84ba627edf07cb5696bdbdb7394f23deea352372  
**Review branch:** spec/r2.7-review  
**Disposition:** NOT APPROVED as implementation baseline.

This is a specification review only. No application code has been implemented, built, tested, certified, or deployed by this review. Keep r2.6 unchanged; corrections belong on the isolated review branch. Do not merge to main or start implementation until cross-document validation and owner approval.

## Findings

### EXR-001 — Excel worksheet subnormal behavior conflicts with ROUND
**Severity: P0 — blocks approval**  
**Files:** tech.md, requirements R14.6, design Property 17, tasks 13.2b–13.3, sources.md.

r2.6 accepts every finite IEEE-754 double and requires non-zero results for `ROUND(1E-320,330)`, `ROUND(1E-320,324)`, and `ROUND(5E-324,324)`. Microsoft's Excel worksheet evaluation documentation states that worksheet subnormal numbers are not supported and values below the minimum positive normal worksheet magnitude (approximately `2.22507385850721E-308`) are converted to positive zero. Therefore the current cases contradict the claimed Excel worksheet compatibility.

**Required correction:** canonicalize imported/computed worksheet values with absolute magnitude below `2.22507385850721E-308` to zero before detector/evaluator dependency use; apply the same rule to ROUND outputs; change the three subnormal regression expectations to zero; update Property 17 oracle/generators and add just-below/at/just-above boundary cases. Explicitly scope this to Excel worksheet values, not VBA Double or generic IEEE arithmetic.

Primary source: Microsoft Learn, *Excel Worksheet and Expression Evaluation*, “Numbers”:  
https://learn.microsoft.com/en-us/office/client-developer/excel/excel-worksheet-and-expression-evaluation

### EXR-002 — Eager Unsupported marking conflicts with lazy IF
**Severity: P1 — correctness blocker**  
**Files:** Requirement 1.5, 7.5, 14.2–14.3; tech rule 6; design parser/evaluator; Property 14; tasks 3 and 13.

The parser description marks a host cell unsupported at import when an unknown function occurs anywhere in its formula. This conflicts with lazy IF. For `=IF(TRUE,1,UNKNOWN())`, the untaken branch should not affect the result.

**Required correction:** retain unknown functions as typed Unsupported AST nodes; do not mark the host formula unsupported solely because an unsupported node exists in an untaken branch; propagate Unsupported only when evaluation reaches it. Keep eager rejection for formula length/depth limits and unparseable syntax. Rule-search refusal applies only to unsupported nodes on the evaluated dependency path. Add fixed/property tests for `IF(TRUE,1,UNKNOWN())=1` and `IF(FALSE,UNKNOWN(),2)=2`.

### EXR-003 — ZIP preflight trusts declared sizes
**Severity: P1 — security blocker**  
**Files:** tech resource guards, design Resource guards, task 5.2, dependency/license list.

Central-directory declared sizes alone do not prove actual decompressed size or integrity. Malformed deflate streams and mismatched local-header/central-directory metadata must not reach SheetJS.

**Required correction:** before SheetJS, use a bounded streaming inflater to count actual decompressed bytes per entry and in aggregate; enforce the 200 MB budgets during inflation; verify CRC-32 and declared-versus-actual sizes; reject malformed/truncated streams, local-header disagreement, overlapping compressed-data ranges, duplicate normalized entry names and path traversal names. Stop immediately on budget exceedance and do not retain inflated payloads. If fflate is selected, pin its exact runtime version and record its MIT license; verify bounded-memory streaming behavior before implementation.

### EXR-004 — Range Ghost may repeatedly scan sheet-wide formulas
**Severity: P1 — performance risk**  
**Files:** design Detector 1, tasks 6, benchmark strategy.

The sibling check can be implemented as a fresh scan of the used range for each candidate formula, creating near-quadratic work on dense formula sheets.

**Required correction:** pre-index numeric data-block boundaries and aggregate formulas once per sheet, keyed by orientation, anchor row/column and range start. Reuse indexes. Add dense-formula benchmarks; measure complexity/runtime against both non-empty cell count and aggregate formula count. O(C + F log F) is a target to validate, not a performance claim until measured.

### EXR-005 — Magic bytes do not uniquely identify XLS/XLSX
**Severity: P1 — import correctness/security risk**  
**Files:** Requirement 1.2, design fileType/guards, task 5.1.

CFB and ZIP are general container formats. Magic bytes identify the outer container, not the Excel document type.

**Required correction:** for CFB, inspect directory and require a Workbook or Book stream with a valid BIFF BOF record; for ZIP, require `[Content_Types].xml`, `xl/workbook.xml`, and workbook relationships before classifying XLSX. Add positive and negative fixtures.

### EXR-006 — CSP may conflict with runtime inline styling
**Severity: P2 — conditional integration risk**  
**Files:** tech CSP, UI design, tasks 1 and 12.

With `style-src 'self'`, inline style attributes and style blocks are not generally allowed. Dynamic grid layout/glow effects could accidentally rely on them.

**Required correction:** use external stylesheet classes; do not weaken CSP with `unsafe-inline`; add Playwright checks for CSP violations and runtime inline styles across flows.

## Cross-document approval gates

- Requirements, design, tech, tasks, tests and sources agree on Excel numeric behavior.
- Lazy IF semantics agree across parser, evaluator, rule search and properties.
- ZIP Stage A enforces actual decompression limits before SheetJS.
- XLS/XLSX classification validates document structure, not just magic bytes.
- Range Ghost indexing is benchmarked on dense formula sheets.
- CSP browser tests report zero violations.
- Runtime dependencies are pinned, licensed and documented.
- No implementation/security/production-readiness claims are made without evidence.

## Verification status

| Item | Status |
|---|---|
| r2.6 files inspected from GitHub | Complete |
| Microsoft worksheet numeric behavior checked against primary documentation | Complete |
| Findings recorded | Complete |
| r2.7 specification edits | Not performed |
| Branch commit and changed-file verification | Complete |
| Cross-document consistency validation | Partial; residual review pass required |
| Application implementation/build/tests | Not started |
| Baseline approval | Not granted |
| Merge to main | Not performed |

## Sources

1. Microsoft Learn — *Excel Worksheet and Expression Evaluation*, Numbers section. It states that Excel worksheets do not support subnormal values and convert subnormal and smaller-than-minimum-positive-normal values to positive zero: https://learn.microsoft.com/en-us/office/client-developer/excel/excel-worksheet-and-expression-evaluation

Correction commits: `994de11d54971a2dafda468c517831aaaef76ab8` and `235e7a577c5759480295d1b7ae49ba130a473464` on `spec/r2.7-review`.
