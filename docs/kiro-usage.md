# Kiro Usage Log — EXORCELL

**Purpose:** contemporaneous evidence for the Kiroween submission. This file records actual Kiro IDE work on the owner's machine. It is not a planned-work checklist and must never contain invented actions or test results.

## Operating rules

1. Create or update one session entry for **every Kiro work session / meaningful implementation round**.
2. Record the branch, starting commit, task IDs, exact objective/prompt (or a concise faithful summary), files changed, commands run, exact test/build outcomes, resulting commit SHA, and unresolved blockers.
3. Distinguish attempted, completed, tested, verified, and owner-approved work. A command that was started is not a passing test.
4. Record Correctness/property-test work, Kiro hooks, steering/spec usage and concrete examples of how Kiro helped. Preserve enough evidence to support the eventual Devpost "How we used Kiro" section.
5. Do not record API keys, passwords, tokens, private workbook contents, or other secrets. Redact sensitive values while retaining the fact that a secret was configured where relevant.
6. Append evidence after each session; do not rewrite or retrospectively embellish previous entries. Corrections must be explicit.

## Project baseline and execution boundary

- Approved specification: r2.7, approved by the owner on 2026-12-01.
- Frozen baseline snapshot branch: `baseline/r2.7-approved-2026-12-01` (created after the approved documentation commit).
- Implementation branch: `implementation/mvp-2026-12-01`.
- Code authoring takes place in Kiro IDE on the owner's machine. This log is committed with the implementation work.
- The repository remains private. No merge to `main`, deployment, public publication, visibility change, or Devpost submission without separate explicit owner approval.
- XLSX import remains closed until the full Stage-A security gate and adversarial evidence pass. See the hard checkpoint in `.kiro/specs/exorcell-mvp/tasks.md`.

## Session template

### KIRO-YYYYMMDD-NN — [short objective]

- **Date/time (Riyadh):**
- **Kiro model / mode (if displayed):**
- **Branch:**
- **Starting commit:**
- **Task IDs:**
- **Objective and prompt:**
- **Spec/steering files consulted:**
- **Files created/changed:**
- **Commands actually run:**
- **Tests/builds:** command, exit status, pass/fail counts, relevant output/evidence
- **Kiro hooks / Correctness used:**
- **Commit SHA (if committed):**
- **Push verification (if pushed):**
- **Unresolved issues / risks:**
- **Owner decisions required:**

## Session entries

### No implementation sessions recorded yet

The approved baseline and the session-log template were prepared before Kiro implementation began. The first implementation session must execute task 1 only and append its factual results below.
