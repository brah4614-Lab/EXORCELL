# Independent numeric-boundary review — 2026-12-05

**Target commit:** abe76110047141cbda85729faba808d14276ab62.
**Review type:** static review of the commit diff, current implementation, tests, requirements.md, design.md and tech.md.
**Not a Kiro session:** this is non-Kiro engineering review. K4 remains pending until an actual Kiro CLI review session is recorded. No desktop Excel oracle run was performed.

## 1. Behaviors introduced by the commit

1. **SheetJS import rejects non-finite numeric values and invalid dates.** toCellInput() raises typed ParseFailure for NaN, positive/negative Infinity and invalid Date values rather than silently converting them to null or a finite number. This is fail-closed and consistent with the workbook-value invariant.
2. **The model rejects non-finite stored numeric values.** makeCell() throws RangeError if a caller bypasses import and tries to construct a numeric cell with NaN/Infinity. This is a deliberate invariant guard; valid finite values, including +/-MAX_VALUE, remain unchanged.
3. **Numeric formula literals that overflow binary64 become Unsupported.** Tokenization refuses non-finite literal values (for example 1E+400) rather than putting Infinity in the AST. This is a safe parser failure, not an Excel error-value claim.
4. **Arithmetic/computed overflow is #NUM!.** num() rejects non-finite computed results, and the BigInt ROUND path returns #NUM! when the rounded result exceeds the finite range. This is explicitly required by Requirement 14 / the steering algorithm; returning the original input as a fallback is forbidden.
5. **Out-of-range numeric text returns #VALUE!.** The NUMERIC_TEXT lexical check passes strings such as 1e400, but JavaScript conversion yields Infinity; toNumber() maps that non-finite conversion to #VALUE! and does not clamp it. Underflowing non-zero numeric text is canonicalized to positive zero while exact negative-zero text preserves -0.

## 2. Specification assessment

- The evaluator semantics table says numeric text in arithmetic is converted to a number and other text gives #VALUE!; it also says NaN/Infinity are invalid inputs that give #VALUE!. It does not explicitly prescribe the error code for syntactically numeric text whose magnitude exceeds the finite binary64 range. Therefore, mapping 1e400 to #VALUE! is a defensible permitted interpretation, not a uniquely mandated result and not a demonstrated contradiction. The tests pin down the chosen behavior.
- Requirement 14 and the steering document explicitly require #NUM! for non-finite rounded results and require worksheet-boundary canonicalization of subnormals. The commit preserves these distinctions: parsing/coercion failure is not conflated with computed arithmetic overflow.
- Rejection of invalid SheetJS numeric/date values and the model invariant are compatible with the explicit requirement that invalid numeric inputs never become ordinary worksheet values. No spec contradiction was found in these changes.
- The Stage-A test changes establish typed rejection before SheetJS for the covered malformed, truncated, appended-data, cancelled and fuzzed inputs. They do not by themselves establish full XLSX/XLS security acceptance; that remains a separate gate.

## 3. Review outcome

**No production-code correction is recommended from this static review.** Keep the current tests and chosen #VALUE! behavior for out-of-range numeric text, while retaining the specification ambiguity as a documented interpretation rather than claiming it was resolved by an Excel oracle.

**Release boundary unchanged:** USER_FILE_IMPORT_ENABLED=false. This review does not approve XLSX or XLS user-file import, does not replace an independent security review, and does not complete K4.

## Evidence reconciliation — 2026-12-05

This document remains a **non-Kiro static engineering review** of commit `abe7611`. Separately, the actual K4 Kiro CLI V3 review session has now been recovered and verified from branch `kiro/k4-review-abe7611`, final head `1894e871279912fd914de5b3a87517fda886d887`, and successful exact-commit CI run [47301291826](https://github.com/brah4614-Lab/EXORCELL/actions/runs/47301291826). The session is recorded in `docs/kiro-usage.md`. This clarification does not convert this static review into a Kiro session, nor does either review approve user-file XLSX/XLS import.
