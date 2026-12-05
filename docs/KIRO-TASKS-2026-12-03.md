# Kiro task pack — 2026-12-03

**Historical task-pack status:** this file was prepared before the sessions ran. The owner subsequently executed K1–K4 through **Kiro CLI V3 in GitHub Codespaces** (machine ID `acp-client`); actual sessions and evidence are recorded in `docs/kiro-usage.md`. K4 was completed on `kiro/k4-review-abe7611`, with successful exact-commit CI runs 47301262744 and 47301291826. This file remains the original prompt/instruction archive; its historical prompts are not evidence that a task is still pending.

**Purpose:** real validation work that benefits the shipped application, chosen so it does not overlap Claude's work. Nothing here rewrites working components.

> *Correction (2026-12-03):* an earlier version of this file said "Kiro IDE on the owner's machine" and used `abe7611` as the starting point. Both were wrong. The surface is Kiro CLI V3 in Codespaces, and every task now starts from the latest `origin/main`.

## 0. Start a session (CLI V3, Codespaces)

Run these in the Codespaces terminal for this repository:

```sh
kiro-cli --version                 # record the exact version in docs/kiro-usage.md
git fetch origin --prune
git status --short                 # must be clean; stop and inspect if it is not
git ls-remote --heads origin 'kiro/k*'   # an existing task branch must be inspected, never overwritten
git switch -c kiro/<task-id> origin/main
git rev-parse HEAD                 # record this base SHA in the session entry
kiro-cli                           # start the agent (V3 is the default harness from CLI 3.0)
```

- Inside the session, run `/hooks` and record the hooks the CLI lists for this workspace. If `/hooks` or any command behaves differently in your installed version, record what actually happened.
- The prompts below can be pasted directly into the CLI chat. They tell the agent which spec and steering files to read, so no IDE-only spec view is needed.

## Isolation rules (all tasks)

1. One branch per task, created from the latest `origin/main` as above. Do not reuse `abe7611` as a base; it is only the commit that K4 reviews.
2. Touch **only** the files listed under "May create / change". New test files are named `*.kiro.test.ts`, so their origin is visible in the tree.
3. Do not edit:
   - `.kiro/hooks/*`, `package.json`, `package-lock.json`, `index.html`, `vite.config.ts` or the CSP;
   - anything under `src/io/` (the security gate).
4. Before committing, have the agent run `npm test` and `bash scripts/kiro-hooks/check-network-csp.sh`. Both must pass. Push the branch; do **not** merge. Claude reviews it, re-runs the full suite and opens the integration PR.
5. Append one session entry per task to `docs/kiro-usage.md` using the existing template, with the real outcome, including failures. Do not edit earlier entries.
6. If Kiro finds a genuine defect in `src/`:
   - keep the failing test;
   - describe the defect in the session entry;
   - propose the smallest fix in a **separate commit** on the same branch, so it can be reviewed on its own.

---

## K1 — Evaluator semantics-table conformance (spec-driven test generation)

- **Branch:** `kiro/k1-semantics-conformance`
- **May create / change:** `tests/core/semanticsTable.kiro.test.ts` (new); `src/core/evaluator/*`
  only as a separate fix commit if a test exposes a defect.
- **Why it is useful:** the "Evaluator semantics (supported subset)" section of
  `.kiro/steering/tech.md` is the contract the Range Ghost impact numbers depend on. An
  independent, rule-by-rule test written from the steering text (not from the code) catches
  any row the current tests do not pin down.
- **Prompt for the Kiro CLI agent:**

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
- **Prompt for the Kiro CLI agent:**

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
- **May create / change:**
  - a temporary probe file, created and deleted by the agent within the session;
  - `.kiro/specs/exorcell-mvp/tasks.md` (checkbox state only);
  - `docs/kiro-usage.md` (append only).
- **Why it is useful:** the four hooks in `.kiro/hooks/` have never been observed running in Kiro on the implemented code, and `tasks.md` still shows every task unchecked.
- **How `PostFileSave` behaves in CLI V3:**
  - The trigger is supported, and its matcher is evaluated against the saved file's path.
  - It responds to files written by the **Kiro agent's own file-writing tools** during the session, not to a manual save in an external editor.
  - So do **not** open `rangeGhost.ts` and save it by hand; that will not trigger anything.
- **Prompt for the Kiro CLI agent (hook probe):**

  > Using your own file-writing tool, create `src/detectors/.kiro-hook-probe.md` containing one line `probe 1`. Then edit it with your file tool to `probe 2`. After each write, report every hook that ran, with its name, command, output summary and exit status, exactly as you observed it. Then delete the file with your own tool, run `git status --short`, and confirm the working tree is clean. Do not modify any other file, hook definition, dependency or lockfile.

  - The path `src/detectors/.kiro-hook-probe.md` matches the matchers of `core-detector-tests` (`npm test`), `benchmark-on-save` (`npm run bench`) and `network-csp-guard` (the guard script).
  - `npm run bench` rewrites `docs/benchmark-results.md` and `bench/results.json`. If only timings or the Node version change, restore them with `git checkout -- docs/benchmark-results.md bench/results.json`. If counts change, stop and report it.
  - `dependency-docs-reminder` only matches `package.json` / `package-lock.json`. Do not edit those files to make it fire; record it as **not exercised**.
  - If a hook does not run in the installed CLI version, record that limitation. Never infer a run from the existence of the JSON file.
- **Prompt for the Kiro CLI agent (task status):**

  > Read `.kiro/specs/exorcell-mvp/tasks.md`. For each sub-task, run the test command that verifies it (for example `npx vitest run tests/core/round.test.ts` for 13.2b) and tick the checkbox **only** if that command passes in this session. Leave unverified items, and tasks 22–27 (release, video, submission), unchecked. List each ticked item with the command that verified it.

- **Accept when:** the session entry records the CLI version, the `/hooks` listing, each observed hook execution (or its absence), the clean working tree after the probe, and every ticked task with its verifying command.

## K4 — Independent review of the numeric-boundary change

- **Branch:** `kiro/k4-review-abe7611`, created from the latest `origin/main` (review only; tests may be added). `abe7611` is the historical commit under review, not the base.
- **May create / change:** `tests/core/numericBoundaries.kiro.test.ts` (new, optional).
- **Why it is useful:** commit `abe7611` made one interpretive decision the spec does not settle
  (numeric text beyond the binary64 range gives `#VALUE!`), and added fail-closed rules at
  import. A second, independent review against requirements 3, 14 and the design's numeric
  domain notes is worth having before release.
- **Prompt for the Kiro CLI agent:**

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

For each `kiro/*` branch, Claude will:
1. check that only the allowed files changed;
2. run `npx tsc --noEmit`, the full `npx vitest run`, the guard script and Playwright;
3. open a PR from that branch into `main`, keeping Kiro's commits and history intact.

Any fix commit to `src/` is reviewed on its own before the PR is merged. Merging remains the owner's decision.
