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

## Kiro CLI V3 / Codespaces context

The implementation work for EXORCELL is running in GitHub Codespaces (machine ID: `acp-client`), accessed via Kiro CLI V3. The original `kiro-usage.md` template referred to "Kiro IDE on the owner's machine" — this is a correction: Task 1 is executing in the CLI V3 / Codespaces environment, not a local IDE session. The session ID, branch, commit, and results below are from that environment.

---

## Session entries

### KIRO-20261202-01 — Task 1: project scaffold, dependencies, configuration, documentation, four Kiro hooks

- **Date/time (Riyadh):** 2026-12-02, approximately 07:00–07:30 +03
- **Kiro model / mode:** Not queried (operator instruction: do not run `/model` or `/usage`; model identity and credit balance not recorded).
- **Branch:** `kiro/task-1-scaffold-2026-12-02` (created from `implementation/mvp-2026-12-01` at `b601967c92c0a1c0e823ccdedb74c52f0f6ffec0`)
- **Starting commit:** `b601967c92c0a1c0e823ccdedb74c52f0f6ffec0`
- **Task IDs:** Task 1 (scaffold) only. No other tasks.
- **Objective and prompt:** Execute `docs/EXORCELL-TASK1-LAUNCH-FINAL.txt` — project scaffold, dependencies, configuration, documentation, four Kiro hooks. Owner-approved instruction file read and executed in full.
- **Spec/steering files consulted:** `.kiro/steering/tech.md`, `.kiro/steering/product.md`, `.kiro/steering/structure.md`, `.kiro/specs/exorcell-mvp/tasks.md`, `.kiro/specs/exorcell-mvp/design.md`
- **Files created/changed:**
  - Created: `package.json`, `package-lock.json`, `vite.config.ts`, `index.html`, `tsconfig.json`, `tsconfig.node.json`, `src/main.tsx`, `src/App.tsx`, `src/vite-env.d.ts`, `.gitignore`, `LICENSE`, `docs/dependencies.md`, `scripts/kiro-hooks/check-network-csp.sh`, `.kiro/hooks/core-detector-tests.json`, `.kiro/hooks/benchmark-on-save.json`, `.kiro/hooks/network-csp-guard.json`, `.kiro/hooks/dependency-docs-reminder.json`
  - Updated (version-pin amendments, Section 6, exactly 4 text locations): `.kiro/steering/tech.md` (Vite `5.x` → `8.4.0`), `.kiro/specs/exorcell-mvp/tasks.md` (Vite `5.x` → `8.4.0`; Vitest → `5.1.2`; `Vite 5.x` → `Vite 8.4.0` in deps description), `.kiro/specs/exorcell-mvp/design.md` (`Vite 5.x` → `Vite 8.4.0`)
  - Updated: `README.md` (added setup and development instructions; existing content preserved), `docs/kiro-usage.md` (this entry)
- **Commands actually run:**
  - `git branch --show-current` → `implementation/mvp-2026-12-01`
  - `git rev-parse HEAD` → `b601967c92c0a1c0e823ccdedb74c52f0f6ffec0` ✓
  - `git merge-base origin/baseline/r2.7-approved-2026-12-01 HEAD` → `1859d9f57456ffcb508b9d269a1b3684871afbaa` ✓
  - `git diff --name-status origin/baseline/r2.7-approved-2026-12-01...HEAD` → only `docs/STATUS-2026-12-01.md` ✓
  - `npm view vite@8.4.0 version dependencies engines dist.integrity --json` — verified
  - `npm view @vitejs/plugin-react@6.3.0 version peerDependencies engines dist.integrity --json` — verified
  - `npm view vitest@5.1.2 version engines dist.integrity --json` — verified
  - `npm view @playwright/test@1.65.2 version dependencies engines dist.integrity --json` — verified
  - `npm view playwright@1.65.2 version dependencies engines dist.integrity --json` — verified
  - `npm view playwright-core@1.65.2 version engines dist.integrity --json` — verified
  - `curl -sI https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` → HTTP 200 ✓
  - `npm install` → added 53 packages, 0 vulnerabilities
  - `npm run build` → exit 0, `dist/index.html` 0.60 kB, `dist/assets/index-*.js` 140.34 kB
  - `npm run typecheck` → exit 0
  - `npm test` → `vitest run --passWithNoTests`, exit 0, no test files found
  - `npm audit --json` → exit 0, 0 vulnerabilities at all severity levels
  - `bash scripts/kiro-hooks/check-network-csp.sh` → PASS
  - Vite 8.4.0 `?worker&inline` fixture build — see Worker observations below
  - Hook JSON validation script (Node) → ALL PASS, all 32 matcher test cases pass
- **Tests/builds:**
  - `npm ci` → exit 0
  - `npm run build` → exit 0 (tsc + vite build)
  - `npm run typecheck` → exit 0
  - `npm test` (vitest run --passWithNoTests) → exit 0 — NO TEST FILES. Empty-suite behavior verified; application test coverage NOT YET APPLICABLE.
  - Playwright E2E: NOT APPLICABLE / NOT RUN in Task 1.
  - `npm audit --json` → exit 0, zero vulnerabilities (info: 0, low: 0, moderate: 0, high: 0, critical: 0)
- **CSP verification:**
  - Source `index.html`: CSP absent ✓
  - `dist/index.html`: exactly 1 CSP meta tag with the approved literal string ✓
  - No `&#39;` encoding ✓
  - `connect-src 'none'` present ✓
  - `worker-src blob:` present, no `data:` added ✓
- **fast-check bundle check:** grep for fast-check/fc patterns in `dist/assets/*.js` → 0 occurrences. fast-check absent from production bundle ✓
- **Kiro hooks / hooks discovery:**
  - Four hook JSON files created: `core-detector-tests.json`, `benchmark-on-save.json`, `network-csp-guard.json`, `dependency-docs-reminder.json`
  - All parse as valid JSON ✓
  - All matcher regex values compile as `RegExp` ✓
  - All 32 matcher test cases (match + no-match, relative + absolute paths) pass ✓
  - Hook names are unique and non-empty ✓
  - Files are in `.kiro/hooks/` — Kiro CLI discovers workspace hooks from that directory at session start
  - `PostFileSave` applies to agent-side saves. Actual triggering in a user editing session is NOT YET VERIFIED in Task 1 (requires a later interactive session).
- **Commit SHA:** `4970aabfe75a44079cdb0d94bc199a4ab30363fa`
- **Push verification:** Branch `kiro/task-1-scaffold-2026-12-02` pushed to `origin` successfully.
- **Draft PR:** https://github.com/brah4614-Lab/EXORCELL/pull/1 (base: `implementation/mvp-2026-12-01`, head: `kiro/task-1-scaffold-2026-12-02`, draft: true)
- **Unresolved issues / risks:** See Worker observations below.
- **Owner decisions required:** See Worker observations below.

#### Vite 8.4.0 `?worker&inline` — observed behaviors (Section 8)

An isolated Vite 8.4.0 `?worker&inline` fixture was built and the generated output inspected. The following observations are recorded as required by Section 8. These are build-artifact observations, not runtime browser tests. Runtime network silence is deferred to Task 12.

**Observation 1 — Blob URL revocation timing.**
The generated worker wrapper revokes the Blob URL from its `error` event listener, **not** immediately after the `new Worker(url)` call succeeds. The existing `design.md` text ("creates a Blob URL … and immediately revokes it") does not match this observed behavior. This discrepancy must be reviewed before the Task 9 worker implementation. The `design.md` Blob URL lifecycle text is NOT modified in Task 1; owner review is required before any amendment.

**Observation 2 — `data:` Worker fallback.**
The generated Vite 8.4.0 wrapper includes a fallback that attempts to construct a `new Worker('data:text/javascript;charset=utf-8,...')` if `URL.createObjectURL` fails (e.g., returns falsy or throws). This fallback is present in the emitted bundle.

**Observation 3 — `data:` fallback blocked by approved CSP.**
The approved CSP contains `worker-src blob:` only. `data:` is intentionally not added to `worker-src`. The `data:` fallback Worker is therefore blocked by the CSP. This is intentional — no `data:` is to be added.

**Observation 4 — `securitypolicyviolation` event.**
A blocked `data:` Worker is not a network request, but it may produce a browser `securitypolicyviolation` event. This event must NOT be described as proof of network activity or as a CSP violation "count zero" for Task 12.

**Unresolved issues:**

1. **Blob URL revocation timing mismatch:** `design.md` says "immediately revokes it"; the generated code revokes on `error` only. This is a design-text accuracy issue, not a security issue. Deferred to owner review before Task 9.

2. **Task 12 / `data:` fallback tension:** Task 12 requirements include asserting zero CSP violations (Task 12.2) AND deliberately simulating `URL.createObjectURL` failure (Task 12.1(g)). The deliberate failure will trigger the `data:` fallback and may generate a `securitypolicyviolation` event. This creates a potential Task 12 acceptance-criteria conflict: zero CSP violations may not hold during the deliberate failure simulation. This issue is recorded here for owner review before Task 12. The Task 12 acceptance criteria must NOT be silently changed, the CSP must NOT be weakened, and the event must NOT be suppressed.

**Static verification results:**
- Worker code embedded in main bundle: YES (no separate worker asset emitted) ✓
- `createObjectURL` constructs a Blob URL: YES ✓
- `worker-src blob:` matches observed Blob URL scheme: YES ✓
- No separate external worker script emitted: CONFIRMED ✓
- `data:` fallback present: YES (blocked by CSP as intended)
- Runtime network silence: NOT VERIFIED in Task 1; deferred to Task 12 Playwright evidence.

#### Correction commit — KIRO-20261202-01-C1

After the initial Task 1 commit (`4970aab`) was amended to `24144e1` and pushed, a minimal correction pass was applied on 2026-12-02. The correction commit on this branch is the current HEAD; `24144e1` was the branch head observed before this correction. Neither SHA is claimed as the final commit here; the actual final SHA is in git history.

Changes in correction pass:
- `README.md`: corrected `connect-src` scope description; clarified Worker is not yet implemented; distinguished intended architecture from runtime-verified behavior; noted `npm test` finds no application test files and Playwright E2E was not run; removed `bench` and `replicas` as currently executable.
- `package.json`: removed `bench` and `replicas` scripts (target files absent, `tsx` not in approved lockfile). The `benchmark-on-save` hook command uses `npm run --if-present bench` and is unaffected.
- `docs/kiro-usage.md`: removed contradictory trailing "No implementation sessions recorded yet" line; added this correction record.
