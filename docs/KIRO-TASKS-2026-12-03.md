# Kiro task pack — 2026-12-03

**Who runs these:** the owner, in Kiro IDE, on the owner's machine. Claude has no Kiro
integration in its environment and does not run, simulate or report Kiro sessions.

**Purpose:** real validation work that benefits the shipped application, chosen so it does
not overlap Claude's in-progress work (docs, merge, deployment, video). Nothing here rewrites
working components.

## Isolation rules (all tasks)

1. Start every task from the same base:
   `git fetch origin && git switch -c kiro/<task-id> origin/claude/mvp`
   (base at the time of writing: `abe7611`; use the latest `claude/mvp` if it has moved).
2. Touch **only** the files listed under "May create / change". New test files are named
   `*.kiro.test.ts` so their origin is visible in the tree.
3. Do not edit `.kiro/hooks/*`, `package.json`, `package-lock.json`, `index.html`, `vite.config.ts`,
   the CSP or anything under `src/io/` (security gate).
4. Before committing, run `npm test` and `bash scripts/kiro-hooks/check-network-csp.sh`;
   both must pass. Push the branch; do **not** merge. Claude reviews, re-runs the full suite
   and integrates.
5. Append one session entry per task to `docs/kiro-usage.md` using the existing template,
   with the real outcome (including failures). Do not edit earlier entries.
6. If Kiro finds a genuine defect in `src/`, keep the failing test, describe the defect in
   the session entry, and propose the smallest fix in a **separate commit** on the same
   branch so it can be reviewed on its own.

---

## K1 — Evaluator semantics-table conformance (spec-driven test generation)

- **Branch:** `kiro/k1-semantics-conformance`
- **May create / change:** `tests/core/semanticsTable.kiro.test.ts` (new); `src/core/evaluator/*`
  only as a separate fix commit if a test exposes a defect.
- **Why it is useful:** the "Evaluator semantics (supported subset)" section of
  `.kiro/steering/tech.md` is the contract the Range Ghost impact numbers depend on. An
  independent, rule-by-rule test written from the steering text (not from the code) catches
  any row the current tests do not pin down.
- **Prompt for Kiro (spec mode):**

  > Read `.kiro/steering/tech.md`, section "Evaluator semantics (supported subset)", and
  > `.kiro/specs/exorcell-mvp/requirements.md` requirement 14. For **every** bullet in that
  > section (blanks, text, booleans, comparisons, errors, IF, IFERROR, ROUND, and each listed
  > function), write at least one example-based test in `tests/core/semanticsTable.kiro.test.ts`
  > that builds a small workbook with `workbook()` from `tests/helpers.ts` and evaluates
  > formulas with `new Evaluator(wb, { cone: () => true })`. Name each `it()` after the bullet
  > it checks. Derive expected values from the steering text only. Do not modify `src/` in the
  > same commit. Run `npx vitest run tests/core/semanticsTable.kiro.test.ts` and report every
  > failure with the bullet it contradicts.

- **Accept when:** every bullet has a named test; the file passes, or each failure is
  documented as either a test mistake (fixed) or a real defect (separate fix commit).

## K2 — Colour contrast check for the haunted theme (task 19 "contrast check")

- **Branch:** `kiro/k2-contrast`
- **May create / change:** `tests/ui/contrast.kiro.test.ts` (new); `src/ui/theme.css` only as a
  separate fix commit if a pair fails.
- **Why it is useful:** task 19 requires a contrast check and none exists yet. The theme uses
  coloured text (`--ghost`, `--imposter`, `--wraith`, `--confirmed`, `--high`, `--medium`,
  `--note`, `--ember`, `--muted`, `--focus`) on dark panels (`--bg`, `--panel`, `--panel-2`).
- **Prompt for Kiro:**

  > Write `tests/ui/contrast.kiro.test.ts` (Vitest, Node environment, no new dependencies). Read
  > `src/ui/theme.css` as text, extract the hex custom properties from `:root`, implement the
  > WCAG 2.x relative-luminance and contrast-ratio formulas, and assert that every text colour
  > listed above reaches at least 4.5:1 against each of `--bg`, `--panel` and `--panel-2`.
  > Print a table of all ratios. If a pair fails, do not change the CSS in the same commit;
  > report it, then propose the smallest colour change in a separate commit and re-run.

- **Accept when:** the test passes on the committed CSS, with the ratio table recorded in the
  session entry.

## K3 — Real hook executions and spec task status

- **Branch:** `kiro/k3-hooks-and-tasks`
- **May create / change:** `.kiro/specs/exorcell-mvp/tasks.md` (checkbox state only);
  `docs/kiro-usage.md` (append).
- **Why it is useful:** the four hooks in `.kiro/hooks/` have not yet been executed by Kiro on
  the implemented code, and `tasks.md` still shows every task unchecked although most are
  implemented and tested.
- **Steps:**
  1. Open `src/detectors/rangeGhost.ts` in Kiro, save it without changes (or add and remove a
     space). Expected: `core-detector-tests` (npm test), `benchmark-on-save` (npm run bench) and
     `network-csp-guard` run. Record each hook's actual output summary and exit status.
     `npm run bench` rewrites `docs/benchmark-results.md` and `bench/results.json`; keep those
     files only if their numbers are unchanged apart from timings, otherwise report the change.
  2. Ask Kiro, in the spec view, to update the checkbox state in `tasks.md` **only** for
     sub-tasks whose evidence it can verify by running the named tests (for example
     `npx vitest run tests/core/round.test.ts` for 13.2b). Leave unverified items unchecked,
     and leave 22–27 (release, video, submission) unchecked.
- **Accept when:** hook outputs and the list of tasks marked complete (with the command that
  verified each) are recorded in the session entry.

## K4 — Independent review of the numeric-boundary change

- **Branch:** `kiro/k4-review-abe7611` (review only; tests may be added)
- **May create / change:** `tests/core/numericBoundaries.kiro.test.ts` (new, optional).
- **Why it is useful:** commit `abe7611` made one interpretive decision the spec does not settle
  (numeric text beyond the binary64 range gives `#VALUE!`), and added fail-closed rules at
  import. A second, independent review against requirements 3, 14 and the design's numeric
  domain notes is worth having before release.
- **Prompt for Kiro:**

  > Review commit `abe7611` against `.kiro/specs/exorcell-mvp/requirements.md` (requirements 3
  > and 14), `design.md` and `.kiro/steering/tech.md` ("Excel worksheet numeric domain", ROUND).
  > List every behaviour change, and for each say whether the spec requires it, permits it, or
  > contradicts it, quoting the relevant spec sentence. Add tests to
  > `tests/core/numericBoundaries.kiro.test.ts` for any boundary you think is still untested.
  > Do not change `src/`.

- **Accept when:** the review findings and any added tests are recorded; contradictions (if
  any) are raised to the owner and Claude before release.

---

## Integration (Claude, after each push)

For each `kiro/*` branch: review the diff, check that only allowed files changed, run
`npx tsc --noEmit`, the full `npx vitest run`, the guard, and Playwright; then merge into
`claude/mvp` with a merge commit that names the branch, so Kiro's commits keep their own
history. Any fix commit to `src/` is reviewed separately before it is merged.
