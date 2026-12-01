# EXORCELL r2.6 specification candidate

**Status:** Candidate (r2.6.1 documentation fixes applied) — transfer complete and verified; awaiting owner approval. Not implementation authorization. Current status: `docs/STATUS-2026-12-01.md`.  
**Source package SHA-256:** `cb62fea098888816dfe3bef6289592ef732ee51d6c5440269bc99d797274c45c`  
**Source archive:** 9 Markdown files; ZIP CRC/integrity verified locally on 2026-11-30.

## Source package inventory

The r2.6 archive contains:

1. `.kiro/steering/product.md`
2. `.kiro/steering/tech.md`
3. `.kiro/steering/structure.md`
4. `.kiro/specs/exorcell-mvp/requirements.md`
5. `.kiro/specs/exorcell-mvp/design.md`
6. `.kiro/specs/exorcell-mvp/tasks.md`
7. `docs/sources.md`
8. `docs/spec-changelog.md`
9. `دليل-الحزمة.md`

## Transfer status

- [x] r2.6 technical steering transferred to this candidate branch.
- [x] Independent audit report transferred to `docs/audits/r2.6-audit-report.md`.
- [x] Independent ROUND audit oracle transferred to `docs/audits/r2.6-audit-oracle.mjs`.
- [x] Remaining eight package files transferred; all nine blob hashes verified at commit `84ba627` (2026-12-01).
- [ ] Owner review and explicit approval of r2.6.
- [ ] Only after approval: implementation-readiness review.

## Verification scope

The standalone oracle was executed with Node.js v22.16.0: 26 fixed cases and 9,991 deterministic random finite binary64 cases; zero mismatches between the production-algorithm mirror and the exact-rational oracle.

This validates only the specified ROUND algorithm comparison. It does not test an EXORCELL application; no application code exists yet.

## Governance

This work is isolated to the private `brah4614-Lab/EXORCELL` repository. The candidate is kept on `spec/r2.6-candidate`; it has not been merged into `main`. No application code, database, deployment, or visibility change is authorized by this transfer.
