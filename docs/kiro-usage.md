# Kiro Usage Log — EXORCELL

**Purpose:** contemporaneous evidence for the Kiroween submission. This file records actual Kiro work and, in clearly separated sections, non-Kiro engineering assistance. It is not a planned-work checklist and must never contain invented actions or test results.

**Kiro surface (as verified):** all documented Kiro work so far (Task 1, session KIRO-20261202-01, corrections C1–C3) used **Kiro CLI V3 in GitHub Codespaces** (machine ID `acp-client`). Kiro tasks K1–K4 (`docs/KIRO-TASKS-2026-12-03.md`) use the same surface and remain **pending**: the owner has not run them yet.

**Current state (2026-12-04):**
- The repository is **public**; the owner changed its visibility.
- The owner selected **GitHub Actions** as the GitHub Pages source.
- PRs #1–#5 are merged, and the MVP is on `main`.
- The public Pages deployment succeeded in run 47152559942.
- The live-site Chromium check passed in run 47153125157.
- Details are in the dated notes at the end of this file.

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
- *Historical (as written on 2026-12-01, superseded):* "Code authoring takes place in Kiro IDE on the owner's machine." This is not what happened. The documented Kiro work used Kiro CLI V3 in GitHub Codespaces, and the MVP code was later written by Claude under the owner's mandate (see "Non-Kiro engineering record").
- *Historical (as written on 2026-12-01, superseded):* "The repository remains private. No merge to `main`, deployment, public publication, visibility change, or Devpost submission without separate explicit owner approval." The owner later approved and carried out these steps: merges #1–#5, public visibility, the Pages source and a verified deployment. The Devpost submission remains the owner's own action.
- Current: this log is committed with the work it records. Releases go through owner-reviewed PRs into `main`.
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
- **Node version:** v24.22.2 (confirmed from execution environment; `node --version` output recorded in original session)
- **npm version at time of session:** 11.19.1 (confirmed from original execution; current snapshot: 11.19.1 — verified 2026-12-02 during final correction pass)
- **Branch:** `kiro/task-1-scaffold-2026-12-02` (created from `implementation/mvp-2026-12-01` at `b601967c92c0a1c0e823ccdedb74c52f0f6ffec0`)
- **Starting commit:** `b601967c92c0a1c0e823ccdedb74c52f0f6ffec0`
- **Task IDs:** Task 1 (scaffold) only. No other tasks.
- **Objective and prompt:** Execute `docs/EXORCELL-TASK1-LAUNCH-FINAL.txt` — project scaffold, dependencies, configuration, documentation, four Kiro hooks. Owner-approved instruction file. Note: `EXORCELL-TASK1-LAUNCH-FINAL.txt` was present as an untracked local transport file (not a tracked repository document) at both `docs/EXORCELL-TASK1-LAUNCH-FINAL.txt` and the discovery path. It was read by the agent and executed; it was not committed.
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
  - Files are in `.kiro/hooks/` — Kiro CLI is documented to discover workspace hooks from that directory. The `/hooks` command is a Kiro CLI user-facing slash command; it cannot be invoked by the agent. Hook file discovery and actual `PostFileSave` trigger execution were NOT observed in this session. Discovery must be confirmed in a subsequent interactive CLI session.
- **Commit SHA:** `24144e1117abbffcb024e74ce3ee1a665e926b9e` (the amended commit that was the branch head at time of initial PR creation; `4970aab` was a transient commit that was immediately amended and force-pushed out of the branch history — it is not part of the current branch ancestry)
- **Push verification:** Branch `kiro/task-1-scaffold-2026-12-02` pushed to `origin` at `24144e1`.
- **Draft PR:** https://github.com/brah4614-Lab/EXORCELL/pull/1 (base: `implementation/mvp-2026-12-01`, head at PR creation: `24144e1`, draft: true)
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

**Observation 5 — ES module Worker (`type: 'module'`).**
`vite.config.ts` sets `worker.format: 'es'`. The generated Vite 8.4.0 wrapper constructs the Worker with `{type: 'module', name: ...}` options, confirming the worker runs as an ES module. This is consistent with the `?worker&inline` inlining behaviour and the `worker-src blob:` CSP directive.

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

After the initial Task 1 commit (`4970aab`) was immediately amended and force-pushed (becoming `24144e1`), a first correction pass was applied on 2026-12-02, producing commit `6ad9e5b`.

**Branch ancestry:** `4970aab` is not part of the current branch history (it was a transient local commit, force-pushed out). The current branch ancestry from the feature branch base is: `b601967` → `24144e1` → `6ad9e5b` → (this correction commit).

Changes in first correction pass (`6ad9e5b`):
- `README.md`: corrected `connect-src` scope; clarified Worker not implemented; distinguished architecture from verified behavior; noted npm test finds no test files; removed bench/replicas as executable.
- `package.json`: removed `bench` and `replicas` scripts. The `benchmark-on-save` hook command uses `npm run --if-present bench` and is unaffected.
- `docs/kiro-usage.md`: removed contradictory trailing line; added this correction record.

#### Correction commit — KIRO-20261202-01-C2

A second (final) correction pass applied on 2026-12-02 per owner instruction.

**Environment snapshot at correction time:**
- `pwd`: `/workspaces/EXORCELL`
- Remote: `origin → https://github.com/brah4614-Lab/EXORCELL`
- Branch: `kiro/task-1-scaffold-2026-12-02`
- HEAD before this commit: `6ad9e5bd28343e2c6038cb80271e959b46dcc791`
- Working tree: clean except six owner transport files (all untracked, not staged)
- `npm --version`: 11.19.1 (current verification snapshot)
- `gh auth status`: authenticated, account `brah4614-Lab`, active (token value not recorded)
- `/hooks`: This is a Kiro CLI user-facing slash command; it cannot be invoked by the agent. Output is NOT AVAILABLE from this session. Hook file discovery and `PostFileSave` trigger execution were not observed in this session.

**Validations run in this correction pass:**
- `npm run typecheck` → exit 0 (now runs both `tsc --noEmit` and `tsc --noEmit -p tsconfig.node.json`)
- `npm run build` → exit 0 (now runs both typechecks before Vite build)
- `npm test` → exit 0, NO TEST FILES — `--passWithNoTests` is not application test coverage
- `npm audit --json` → exit 0, 0 vulnerabilities at all severity levels
- `bash scripts/kiro-hooks/check-network-csp.sh` → exit 0, PASS
- Guard probe matrix: 11 probes, all correct (2 expected-PASS, 9 expected-FAIL)
- Hook JSON and matcher validation: all pass (32 test cases)
- Playwright E2E: NOT RUN — not applicable in Task 1
- Runtime browser network silence: NOT VERIFIED — deferred to Task 12

**Changes in second correction pass:**
- `scripts/kiro-hooks/check-network-csp.sh`: expanded pattern coverage (all required file extensions, identifier-aware patterns, HTML external resource checks, namespace allowlist, `REPO_ROOT` env override for testability); removed `set -euo pipefail` abort-on-no-match defect; added duplicate-CSP-tag count check.
- `tsconfig.node.json`: added `skipLibCheck: true`. Justification: all errors from `tsc --noEmit -p tsconfig.node.json` without this flag were exclusively inside `node_modules/` `.d.ts` files (`vite`, `rolldown`, `@rolldown/pluginutils`) needing `@types/node`. Zero errors in project-owned source. `skipLibCheck: true` skips external `.d.ts` files while keeping full checking of project-owned `.ts` files. Adding `@types/node` is not in the approved lockfile and is not needed for our own code.
- `package.json`: wired `tsc --noEmit -p tsconfig.node.json` into `typecheck` and `build` scripts.
- `vite.config.ts`: removed stale `rollupOptions` placeholder comment (did not describe any actual configuration).
- `docs/dependencies.md`: corrected runtime dependency section; distinguished declared from currently-bundled; stated xlsx and @zip.js/zip.js are declared but not yet imported by the Task 1 scaffold; clarified application Worker is not implemented.
- `docs/kiro-usage.md`: corrected commit history (4970aab transient status); recorded Node v24.22.2 and npm 11.19.1; recorded gh auth result; recorded /hooks not-invokable status; added worker.format/type:module observation; added this record.

#### Correction commit — KIRO-20261202-01-C3

A third correction pass applied 2026-12-02 per owner instruction. HEAD before this commit: `b8bfa6c6d6594f3eb42e414f2de69634cbba237c`.

**Context:** Kiro CLI V3 in GitHub Codespaces (machine ID: `acp-client`). Not a local Kiro IDE session.

**Changes in third correction pass:**
- `scripts/kiro-hooks/check-network-csp.sh`: restored `set -euo pipefail` (removed in C2 — this was incorrect; the correct fix is to handle grep's exit codes explicitly within the `set -e` context using `|| STATUS=$?` capture). Rewrote the script to use `safe_grep` (nameref pattern, bash 5.2) that captures grep exit code and distinguishes exit 0 (match), 1 (no match), and >1 (scan error) without suppressing errors. Added fail-closed preconditions: verify `src/` exists as a readable directory, verify `index.html` exists as a readable regular file, detect symlinked source files. Replaced `|| true` grep suppression with explicit exit-code handling throughout. Added meta-refresh detection (HTTP/HTTPS/protocol-relative destinations and HTML-encoded `&#58;` scheme). Improved HTML attribute scanning: PCRE lookbehind to exclude `data-*` attributes; flattened-HTML approach for attributes split across lines; unquoted attribute value detection; `xlink:href` support; full srcset multi-candidate inspection. XML namespace allowlist: sed-based token removal (removes only the exact quoted token, not entire lines); case-insensitive URL detection; namespace prefix not allowlisted. Accepts `REPO_ROOT` from environment for isolated testing.
- `README.md`: replaced stale "Specification phase. Application implementation has not started" status with accurate Task 1 scaffold status and clear statement that application features, detectors, Worker, and XLSX import remain unimplemented.
- `docs/kiro-usage.md`: added this correction record.

**Validations (third correction pass):**
- `npm run typecheck` → exit 0
- `npm run build` → exit 0
- `npm test` → exit 0, NO TEST FILES — `--passWithNoTests` is not application test coverage
- `npm audit --json` → exit 0, 0 vulnerabilities at all severity levels
- `bash scripts/kiro-hooks/check-network-csp.sh` → exit 0, PASS
- Guard regression probe matrix: 57 probes across 7 groups, **57/57 pass**. See individual results recorded in this session.
- Hook JSON and matcher validation: all 4 files valid, all matcher test cases pass
- Playwright E2E: NOT RUN
- Runtime browser network silence: NOT VERIFIED — deferred to Task 12
- `/hooks`: NOT INVOKABLE by agent; discovery and trigger execution NOT OBSERVED

#### Correction commit — Task 1 C4 (Claude, not a Kiro session)

**Author:** Claude (Anthropic), acting under the owner's 2026-12-02 autonomous engineering directive. This pass was **not** performed by Kiro and is recorded here only to keep the Task 1 history complete. HEAD before this commit: `bb3da37b2eec58baebd27512ad78ef94b871d031`.

**Changes:**
- `scripts/kiro-hooks/check-network-csp.sh`:
  - XML namespace allowlist now uses bash literal string replacement of the exact quoted token (`"ns"`, `'ns'`, `` `ns` ``). The previous `sed` pattern treated `.` as a regex wildcard, so a near-miss host such as `http://wwwXw3Xorg/2000/svg` was silently allowed.
  - The symlink `find` scan now fails closed on any non-zero exit (previously `2>/dev/null || true`).
  - `srcset` values are inspected when quoted or unquoted (including protocol-relative candidates); `data-srcset` is excluded.
  - Meta-refresh detection accepts quoted, single-quoted and unquoted `http-equiv`/`content` values in any attribute order; `\r` is included when flattening.
- `tests/scripts/checkNetworkCsp.test.ts`: 21 focused regression cases that run the real guard against isolated `REPO_ROOT` trees. Five of them fail on the C3 script and all pass on C4. The unreadable-subdirectory case is skipped when the test runs as root (permissions do not apply to root); it was verified separately as an unprivileged user (`find` exit 1 → `SCAN ERROR`, exit 1).
- `README.md`: tests row updated.

**Validation (2026-12-02, Node 22.23.5, GNU bash/grep, run by Claude):**

| Command / case | Expected | Actual | Exit |
|---|---|---|---|
| `bash -n scripts/kiro-hooks/check-network-csp.sh` | no syntax error | no output | 0 |
| `npx vitest run tests/scripts` (46 cases) | all pass | 45 passed, 1 skipped (the unreadable-subdirectory case is skipped under root, where file permissions do not apply) | 0 |
| — each of the 6 approved namespace tokens as a quoted literal | PASS | PASS (6/6) | 0 |
| — each token + same-line `https://evil.example/x` | FAIL | FAIL (6/6) | 1 |
| — each token with `www.w3.org` replaced by `www.w3.org.evil.example` (lookalike) | FAIL | FAIL (6/6) | 1 |
| — each token + `x` suffix | FAIL | FAIL (6/6) | 1 |
| — `http://wwwXw3Xorg/2000/svg` (regex-wildcard near miss) | FAIL | FAIL | 1 |
| — quoted srcset `/a.png 1x, https://evil.example/b.png 2x` (local first, external second) | FAIL | FAIL | 1 |
| — quoted srcset with protocol-relative second candidate | FAIL | FAIL | 1 |
| — unquoted `srcset=https://…`, `srcset=//…`, `<source srcset=HTTPS://…>` | FAIL | FAIL | 1 |
| — `data-srcset="https://example.com/doc"` | PASS | PASS | 0 |
| — meta refresh: quoted http/https, unquoted `http-equiv`/`content`, single-quoted, reversed attribute order, split across lines, `//host`, `https&#58;//`, `https&#x3A;//` | FAIL | FAIL (all) | 1 |
| — meta refresh `content="5;url=/index.html"` (same-origin) | PASS | PASS | 0 |
| `find` exit-code-1 simulation: `src/locked` mode 000, guard run as user `nobody` | FAIL closed | `SCAN ERROR [symlink scan]: find exited with code 1` | 1 |
| `bash scripts/kiro-hooks/check-network-csp.sh` (working tree) | PASS | PASS | 0 |
| `git diff --check` (worktree and last two commits) | no whitespace errors | no output | 0 |

The 5 C4-specific cases were also run against the C3 script (`bb3da37`) and failed there, confirming the tests detect the corrected defects.

**Reconciliation with the owner's Codespaces workspace:** the uncommitted C3 edits that existed only in the owner's Codespaces workspace were **not accessible** to Claude and were **not** inspected, preserved or merged. C4 independently implements the corrections described for them, starting from the pushed commit `bb3da37`. Direct reconciliation with that local diff could not be verified. The owner's untracked transport/evidence files were not staged, modified or published.

---

## Non-Kiro engineering record — MVP implementation by Claude (2026-12-02 → 2026-12-03)

**This section is not a Kiro session.** It records work done by Claude (Anthropic) under the owner's
"Full autonomous end-to-end engineering mandate" of 2026-12-02, on branch `claude/mvp`, so that the
Kiro evidence above is not confused with it. Claude had no Kiro integration in its environment; it
did not run Kiro, did not trigger Kiro hooks and did not use Kiro's Correctness feature. Where Claude
ran the same commands that the hooks invoke (`npm test`, `npm run bench`, the guard script), those
were ordinary shell runs, not hook executions.

**What Kiro contributed, and what Claude built on:** the r2.7 specification (requirements, design
with Properties 1–17, tasks) and steering files in `.kiro/`, authored by the owner with AI
assistance and approved 2026-12-01; Task 1 (scaffold, pinned dependencies, Vite CSP plugin, four
hooks, guard script) from Kiro session KIRO-20261202-01 and its corrections C1–C3. Claude's
implementation follows that spec task by task and its tests are derived from those Properties.

| Commit | Scope (spec tasks) |
|---|---|
| `49815e9` | Tasks 2–4, 6–8, 13–15, 17: A1 addressing, parser, R1C1 patterns, immutable model, evaluator, ROUND (BigInt algorithm), three detectors, findings |
| `def03dc` | Tasks 5, 11, 16: XLSX Stage-A gate, XLS CFB/BIFF validation, guarded SheetJS import, replicas |
| `687193c` | Task 9: worker, WorkerClient state machine |
| `3bd3470` | Tasks 10, 12, 19, 20: UI, Playwright flows (a)–(g), exports |
| `408e286`, `c6012f2` | Tooling: `@types/node`, Node type-stripping refactor |
| `66a9a20` | Task 18: benchmark |
| `abe7611` | Numeric boundaries; fail-closed Stage-A tests |

**Verification evidence (2026-12-03):** GitHub Actions run 47086053954 on `abe7611` passed every
step (npm ci, typecheck, 218 unit/property tests + 1 skipped under root, production build, guard,
Playwright E2E 10/10 with bundled Chromium, npm audit). Locally: SheetJS 0.20.3 tarball SHA-512
matched the lockfile; Playwright 10/10 on Google Chrome. Spec deviations found while implementing
are recorded in `docs/spec-changelog.md` (2026-12-03, D-01 … D-12).

**Kiro work still available to the owner:** see `docs/KIRO-TASKS-2026-12-03.md` (isolated
branches `kiro/k1…k4`). Any such session must be logged above as a `KIRO-…` entry with its real
outcome; Claude will review and integrate those branches without rewriting their history.

---

## Correction and status note — 2026-12-03 (added by Claude; earlier entries unchanged)

- **Kiro surface.** The baseline section originally said code authoring "takes place in Kiro IDE on the owner's machine" (now marked as historical). The documented Kiro work did not happen there. Task 1 (KIRO-20261202-01 and corrections C1–C3) used **Kiro CLI V3 in GitHub Codespaces** (machine ID `acp-client`), as the "Kiro CLI V3 / Codespaces context" section records. The pending tasks K1–K4 (`docs/KIRO-TASKS-2026-12-03.md`) are written for that same CLI V3 / Codespaces surface.
- **Test count correction.** The MVP record above says CI run 47086053954 had "218 unit/property tests + 1 skipped under root". That is wrong for CI. The CI log shows `Tests 219 passed (219)`; the one skip happens only in local runs as root. CI run 47142805233 on `main` (`8f9ead2`) also shows 219 passed, 17 test files, and Playwright 10 passed.
- **Owner actions (reported by the owner, 2026-12-03).** The owner changed the repository visibility to **Public** and the GitHub Pages source to **GitHub Actions**, and made no other changes.
  - Independently confirmed by Claude: `visibility=public` and `has_pages=true` from the repository API.
  - The dedicated Pages endpoint (`GET /repos/…/pages`) could not be read from Claude's environment (proxy returns 403), so the build-source value itself was not read directly.
- **Deployment.** This note does not record a successful deployment. See the next entry for the verified result.
- **K1–K4 status:** pending (not executed in Kiro yet).

## Deployment record — 2026-12-03 (Claude; not a Kiro session)

- **Before dispatching, checked:**
  - latest `origin/main` = `8f9ead285c8f4d8a21a1c9fed470635533a769cd`;
  - repository API: `visibility=public`, `has_pages=true`;
  - no Pages run had happened after the owner's settings change.
  The `/pages` endpoint itself was not readable from Claude's environment.
- **One fresh deployment:** `gh workflow run pages.yml --ref main` → run **47152559942**. Both jobs succeeded: `build` (tests, build, network/CSP guard, artifact upload) and `deploy`.
- **Independent functional check of the public site.** Claude's own environment cannot open `github.io`: the shell proxy refuses it, and the Chrome extension was not connected. So the check ran on a GitHub-hosted runner, using the read-only workflow `.github/workflows/live-check.yml` (run **47153125157**, Chromium, `tests/live/live.spec.ts`). Result: **1 passed**. It verified against `https://brah4614-lab.github.io/EXORCELL/`:
  - HTTP 200, with the exact approved CSP present once in the served HTML;
  - the worker reaches Ready;
  - Reinhart–Rogoff replica → Range Ghost HIGH with `L30:L49`, and the fix preview removes the finding;
  - PHE replica → possible truncation; with the generated CSV, keys and same-scope confirmation → CONFIRMED, 15,841 missing;
  - zero network requests after Ready;
  - zero CSP violations;
  - at the final assertion point, `localStorage` and `sessionStorage` are empty and no document-accessible cookies are present. This is not an audit of every storage mechanism; IndexedDB, for example, is not checked.
- **Not verified:** behaviour in browsers other than Chromium; the uploaded screenshot artifact could not be downloaded into Claude's environment.

### KIRO-20261204-K1 — K1: evaluator semantics-table conformance tests

- **Date/time:** 2026-12-04, ~07:00–07:10 UTC (machine clock, `date -u`); Riyadh time not recorded.
- **Kiro model / mode (if displayed):** Kiro CLI; model shown as "Auto". The owner's prompt recorded CLI 3.8.1; `kiro-cli --version` run inside this session printed `kiro-cli 3.8.2`. The discrepancy is unexplained.
- **Branch:** `kiro/k1-semantics-conformance`
- **Starting commit:** `76f6d330ad5f860b9076314dc273780a86639100` (HEAD, branch name and clean tree verified before any change).
- **Task IDs:** K1 (`docs/KIRO-TASKS-2026-12-03.md`).
- **Objective and prompt:** write a rule-by-rule conformance suite from the steering text for every bullet of "Evaluator semantics (supported subset)", without touching `src/`.
- **Spec/steering files consulted:** `.kiro/steering/tech.md`, `.kiro/specs/exorcell-mvp/requirements.md` (Req. 14), `docs/KIRO-TASKS-2026-12-03.md` (K1), `tests/helpers.ts`, `tests/core/evaluator.test.ts`, `docs/kiro-usage.md` (template). `tests/core/round.test.ts`, `tests/core/roundOracle.ts` and `src/core/evaluator/*` were not read in full; only `values.ts` was read, for the value shapes needed by the harness.
- **Files created/changed:** `tests/core/semanticsTable.kiro.test.ts` (new, 122 tests); `docs/kiro-usage.md` (this entry). No production source changed.
- **Commands actually run:** branch/HEAD/status checks; `npx vitest run tests/core/semanticsTable.kiro.test.ts`; `npm ci` (the worktree had no `node_modules`; my first `npx vitest` attempt tried to fetch vitest@5.1.2 and failed on the config import, before `npm ci`); `npm test`; `npx vitest run tests/io/sheetjs.test.ts` (twice, once with my new file stashed away); `bash scripts/kiro-hooks/check-network-csp.sh`; `git diff --check`.
- **Tests/builds:**
  - `npx vitest run tests/core/semanticsTable.kiro.test.ts`: exit 0, 1 file, 122/122 passed.
  - `npm test`: exit 1. 17 of 18 files passed, 340 of 341 tests passed, 1 unhandled error: `Worker exited unexpectedly with signal SIGTERM during started state while running test file tests/io/sheetjs.test.ts` (that file reports 1 of 4 tests passed before the worker died). The same failure reproduces when run alone, and with my new file stashed away (base state), so it is not caused by this change. Cause not investigated (`src/io` and its tests are out of K1 scope). The "npm test must pass" acceptance condition is therefore NOT met in this Codespace; CI status of this commit was not checked.
  - `bash scripts/kiro-hooks/check-network-csp.sh`: exit 0, "PASS". `dist/index.html` did not exist, so the production-CSP part was reported "NOT YET APPLICABLE"; only the source `index.html` checks ran.
  - `git diff --check`: exit 0, no output.
- **Kiro hooks / Correctness used:** `/hooks` was run earlier by the owner and listed four PostFileSave hooks: `benchmark-on-save`, `core-detector-tests`, `dependency-docs-reminder`, `network-csp-guard`. No hook execution (no HOOK_INSTRUCTION output) was observed in this session. Registration is not evidence of execution.
- **Defects / specification notes:** no production defect found; all 122 tests passed on first run. Not tested because the spec is silent or ambiguous: MIN/MAX with no numeric values; COUNTA on an empty-string cell; blank-vs-blank comparison; `#NULL!` handling; coercion of scalar (non-range) text/boolean arguments inside aggregates (the spec states only the range behaviour). Low-level ROUND boundaries were left to `tests/core/round.test.ts`.
- **Commit SHA (if committed):** `08c252503af9d2bc8c9dd297941d24f53536c78d` (tests + this entry). This SHA line was added in a second, log-only commit.
- **Push verification (if pushed):** `git push -u origin kiro/k1-semantics-conformance` created the new remote branch (`* [new branch]`) with `08c2525`. No PR opened, `main` untouched.
- **Unresolved issues / risks:** the `tests/io/sheetjs.test.ts` worker SIGTERM above; the CLI version discrepancy above.
- **Owner decisions required:** whether the `sheetjs.test.ts` failure is an environment limit of this Codespace (check CI) or needs a separate look.

### KIRO-20261204-K2 — K2: WCAG 2.1 AA colour contrast test

- **Date/time:** 2026-12-04, ~07:26–08:02 UTC (machine clock, `date -u`); Riyadh time not recorded.
- **Environment:** Kiro CLI in GitHub Codespaces (machine ID `acp-client`), model shown as "Auto". `kiro-cli --version` run in this session printed `kiro-cli 3.8.2`.
- **Repository / worktree / branch:** `brah4614-Lab/EXORCELL`, `/workspaces/EXORCELL-k2`, `kiro/k2-contrast`.
- **Starting commit:** `522422389d99cab75ade2f12fa1ec3d8d9a322a5` (path, branch, HEAD and clean tree verified before any change).
- **Task ID:** K2 (`docs/KIRO-TASKS-2026-12-03.md`).
- **Files created/changed:** `tests/ui/contrast.kiro.test.ts` (new, 47 tests: 15 extraction, 1 formula self-check, 1 table-and-minimum, 30 pair tests); `docs/kiro-usage.md` (this entry). `src/ui/theme.css` and all production source, dependencies, lockfile, configuration, CSP and hooks are unchanged. **No CSS change was necessary.**
- **Test design:** `// @vitest-environment node`; reads `src/ui/theme.css` as text; extracts the 13 hex custom properties from `:root` and fails if any is missing, duplicated, declared outside `:root`, or not `#RRGGBB`; WCAG 2.x relative luminance and contrast ratio; asserts `ratio >= 4.5` independently for each of the 30 pairs.
- **Commands actually run and results:**
  - `npm ci` (worktree had no `node_modules`): exit 0.
  - `npx vitest run tests/ui/contrast.kiro.test.ts`: exit 0, 47/47 passed. (A first run failed 46 tests because of a bug in my `:root` regex, which required `}` before `:root` and so missed the block after the file's leading comment. I fixed the regex in the test; the CSS was not touched.)
  - `npm test`, first run: exit 1; 18 of 19 files passed, 385 of 388 tests passed, 1 unhandled error: `Worker exited unexpectedly with signal SIGTERM during started state while running test file tests/io/sheetjs.test.ts`.
  - `npm test`, retry: exit 1; 18 of 19 files, 386 of 388 tests, same SIGTERM.
  - `npm test -- --no-file-parallelism` (diagnostic): exit 1; 18 of 19 files, 385 of 388 tests, same SIGTERM in `tests/io/sheetjs.test.ts`.
  - `tests/io/sheetjs.test.ts` run alone: 1 of 4 tests passed, same SIGTERM. A similar failure was recorded in the K1 Codespaces session; GitHub Actions later passed the K1 suite.
  - `npm run build`: exit 0 (chunk-size warning only).
  - `bash scripts/kiro-hooks/check-network-csp.sh` (run after the build): exit 0, PASS, including the production `dist/index.html` checks (approved CSP exactly once, one CSP meta tag, no `&#39;`, `connect-src 'none'`, `worker-src blob:`, no `data:` in `worker-src`).
  - `git diff --check`: exit 0, but run while the new test was still untracked, so it did not cover that file. The staged check (`git diff --cached --check`) is run before commit.
- **Contrast ratios (generated by the test from the values extracted from `theme.css`):**

| text \ bg | --bg #0e0c12 | --panel #17141d | --panel-2 #1f1b27 |
|---|---|---|---|
| --ghost #9fd3ff | 12.26 | 11.47 | 10.64 |
| --imposter #e3b6ff | 11.48 | 10.74 | 9.97 |
| --wraith #ffd479 | 13.84 | 12.95 | 12.01 |
| --confirmed #ff8f8f | 8.87 | 8.30 | 7.70 |
| --high #ffad80 | 10.69 | 10.00 | 9.27 |
| --medium #ffd479 | 13.84 | 12.95 | 12.01 |
| --note #9fd3ff | 12.26 | 11.47 | 10.64 |
| --ember #ffad80 | 10.69 | 10.00 | 9.27 |
| --muted #b9ad95 | 8.77 | 8.21 | 7.61 |
| --focus #fff3a6 | 17.24 | 16.13 | 14.97 |

  Minimum: `--muted` (#b9ad95) on `--panel-2` (#1f1b27) = 7.61:1 (required 4.5:1). All 30 pairs pass.
- **Kiro hooks:** no hook execution (no HOOK_INSTRUCTION output) was observed in this session.
- **Controlled CI-first validation exception:** the local full suite did not pass (see above), so the "full `npm test` must pass before commit" rule was waived for this commit on the owner's instruction. The cause of the SIGTERM is **unknown**; out-of-memory was not proven. The local full suite is NOT claimed to pass. **A full GitHub Actions run on the pushed K2 commit (unit/property tests, typecheck, build, network/CSP guard, Playwright E2E, dependency audit) is mandatory before any PR is opened; it is pending at the time of writing.**
- **Commit SHA / push verification:** `157fbd7c2b3dcb8d84ba7e1d3ec9ae7b261109ac` (test + this entry; staged check `git diff --cached --check` exit 0, exactly two files staged). `git push -u origin kiro/k2-contrast` created the new remote branch (`* [new branch]`). No PR opened, `main` untouched. This line was added in a second, log-only commit.
- **Unresolved issues / risks:** the `tests/io/sheetjs.test.ts` worker SIGTERM in this Codespace; CI result pending.

### KIRO-20261204-K4 — K4: independent review of the numeric-boundary commit abe7611

- **Date/time:** 2026-12-04, ~08:39–08:55 UTC (machine clock, `date -u`); Riyadh time not recorded.
- **Environment:** Kiro CLI in GitHub Codespaces (machine ID `acp-client`); `kiro-cli --version` printed `kiro-cli 3.8.2`.
- **Branch / base:** `kiro/k4-review-abe7611`, created from `origin/main` = `4ef17511dd56704fb6d68d1a256769b0b3739336` (tree clean; neither local nor remote K4 branch existed). PR #9 / the K3 branch were not used as base. `origin/kiro/k3-hooks-and-tasks` had moved to `fa99a76` during this session; not touched.
- **Reviewed commit:** `abe76110047141cbda85729faba808d14276ab62`, parent `66a9a20c3bd91cfd871a13fa9a692ed5860af144` (complete diff read for all six files). Production code was not modified.
- **Spec sources read:** `requirements.md` (Req. 1, 3, 14), `design.md` (Property 17 and numeric sections), `tech.md` (Evaluator semantics, Excel worksheet numeric domain, ROUND algorithm), `docs/spec-changelog.md` (D-01..D-04).
- **Existing tests read:** `tests/core/numericBoundaries.test.ts`, `round.test.ts`, `roundOracle.ts`, `tests/io/importWorkbook.test.ts`, `stageAFallthrough.test.ts`.

#### Review matrix

Classifications use only: REQUIRED, PERMITTED, CONTRADICTED, NOT SPECIFIED / OWNER INTERPRETATION, NOT APPLICABLE. "Owner" = owner approval/decision needed.

| # | Behavior change | Requirement | Exact specification text | Classification | Evidence and reasoning | Owner |
|---|---|---|---|---|---|---|
| A1 | SheetJS `t:'n'` NaN/±Infinity → `ParseFailure` (whole import stops) | Req 1.4; tech.md numeric domain | Req 1.4: "IF the file cannot be parsed THEN EXORCELL SHALL show a plain-language error and SHALL NOT show partial findings." tech.md: "`NaN` and `Infinity` are invalid inputs and give `#VALUE!`" | NOT SPECIFIED / OWNER INTERPRETATION | The tech.md sentence sits in the evaluator/ROUND domain paragraph and names a cell-level `#VALUE!` result, not a whole-file failure. Failing the import is compatible with Req 1.4 and prevents partial findings, but the spec does not say a non-finite cell makes the file "unparseable". `ParseFailure` is a typed import error with a plain message naming the cell address, and it is thrown before `new WorkbookModel`, so no model or finding exists. Real SheetJS delivery of NaN/Infinity was not tested (tests inject a fake SheetJS). Recorded as D-02. | Owner-approved (D-02): fail-closed project policy, not a claim that `ParseFailure` is mandated by Req 1 |
| A2 | `t:'d'` invalid Date → `ParseFailure` | Req 1.4 | same as A1 | NOT SPECIFIED / OWNER INTERPRETATION | Same reasoning. Side observation, outside this commit: `cellDates:false` is passed to SheetJS, so `t:'d'` is not normally produced; a valid Date is stored as epoch milliseconds (`getTime()`), not an Excel serial. | Owner-approved with A1 |
| B | `makeCell` throws `RangeError` on non-finite number | Req 14.3 principle; tech.md rule 6 | tech.md rule 6: "The app never shows a number it could not actually compute." | PERMITTED | Deliberate internal invariant, not the public error contract. The only production caller creating cells from external data is `importWorkbook`, whose `toCellInput` throws `ParseFailure` first for `t:'n'` and `t:'d'`; other cell types cannot yield a number. If a RangeError did escape, `analyze.worker.ts` maps any non-import error to kind `internal-error` (not a raw leak). Residual: `fromCell` still maps a non-finite stored value to `#NUM!` while tech.md says non-finite inputs give `#VALUE!`; unreachable after the invariant, so only dead-code inconsistency. | No |
| C | Numeric literal beyond binary64 (`1E+400`) → unsupported | tech.md Unsupported list | tech.md: "an unknown function, array formula, defined name, external link, cycle, or formula over formula limits yields a typed `Unsupported(reason)`" | NOT SPECIFIED / OWNER INTERPRETATION | An out-of-range literal is not in the list. The choice is consistent with Req 14 "SHALL NOT display an `Unsupported` result as a number" and the no-guessing principle. Observed: `parseFormula('1+1E+400+2')` and `makeCell` report `["parse-error:number-out-of-range"]`; the tokenizer returns at the bad token, so the whole formula is unsupported, not just the literal. `1.7976931348623157E+308` is preserved exactly (existing test). Underflow is treated differently: `1E-400` parses to +0 (no unsupported), consistent with canonicalisation but asymmetric with overflow. Recorded as D-02. | Owner-approved: conservative project interpretation, not a normative requirement |
| D1 | Ordinary numeric text `"3"` | tech.md Text | "in arithmetic, numeric text (e.g. `"3"`) is converted to a number" | REQUIRED | Unchanged by the commit; covered by existing evaluator and semantics tests. | No |
| D2 | `"1e400"`, `"-1e400"` → `#VALUE!` | tech.md Text; numeric domain | "any other text gives `#VALUE!`"; "a mathematically rounded result outside the maximum finite range gives `#NUM!`" | NOT SPECIFIED / OWNER INTERPRETATION | The text is syntactically numeric, so "any other text" does not clearly cover it, and the `#NUM!` sentence is about rounded results. The changelog (D-03) itself says "The spec does not say"; D-03 is an owner interpretation, not a normative requirement. D-03's claim that Excel's VALUE does the same was not verified in this session. Not an infinity, not clamped: consistent with every rule that is stated. | Owner-approved (D-03) as an EXORCELL project interpretation; not independently proven to match Microsoft Excel |
| D3 | Positive text underflow `"1e-400"` → +0 | numeric domain | Req 14: "canonicalize non-zero finite numeric values with `0 < abs(x) < 2.22507385850721E-308` to positive zero" | PERMITTED | `Number("1e-400")` is +0 and a subnormal text (`"1e-320"`) is canonicalised to +0; both satisfy the wording. Covered (positive only) by existing test. | No |
| D4 | Negative text underflow `"-1e-400"` | numeric domain; D-03 | Req 14: "EXORCELL SHALL preserve the IEEE negative-zero sign when present; negative zero is distinct from subnormal underflow." D-03: "Text that underflows (`"1e-400"`) becomes +0 like any subnormal." | NOT SPECIFIED / OWNER INTERPRETATION; owner rule (D-03/D-04 rule A): non-zero text underflow is +0 regardless of sign. Implementation MISMATCH 1 | The implementation returns exact -0 (JS `Number("-1e-400")` is -0 and `canonicalNumber` keeps -0). The normative text has no rule for text. The only underflow-to-zero rule that is explicit (ROUND, tech.md Step 7) says binary64 conversion underflow "differs from exact signed zero" and returns positive 0 regardless of sign; D-03 says +0. | Resolved by owner rule; production fix needed separately |
| D5 | `"NaN"`, `"Infinity"` → `#VALUE!` | tech.md Text | "any other text gives `#VALUE!`" | REQUIRED | Rejected by the `NUMERIC_TEXT` pattern before conversion (existing test). | No |
| F1 | ROUND non-finite `x` or `n` → `#VALUE!` | tech.md numeric domain; Req 14.6 | "`NaN` and `Infinity` are invalid inputs and give `#VALUE!`" | REQUIRED | Existing `numericBoundaries.test.ts` (6 argument pairs) and `round.test.ts`. Input errors (`#VALUE!`) are separate from mathematical overflow (`#NUM!`). | No |
| F2 | ROUND/arithmetic overflow → `#NUM!`, ±MAX_VALUE unchanged | Req 14.6; tech.md | "The result is `#NUM!` if `Number(numStr)` is not finite." "Returning `x` unchanged on any overflow condition is not permitted." | REQUIRED | Existing tests: `ROUND(MAX,-308)`, `ROUND(1.7E+308,-308)`, `num()`, arithmetic overflow cells B1–B7, B15. | No |
| G | Req 3 (workbook view) | Req 3.1–3.4 | Req 3.1: "WHEN analysis completes THEN EXORCELL SHALL render the selected sheet in a scrollable grid showing values and, on selection, the cell's formula." | NOT APPLICABLE | Req 3 governs the grid/UI (display, highlighting, scrolling, virtualisation) and contains no numeric-boundary criterion. The only indirect link: Req 14.3's no-Unsupported-as-number rule affects what the grid may display. | No |
| H | Stage-A tests (`stageAFallthrough.test.ts`) | Req 1.2, 1.3, 1.6 | Req 1.6: "THE "before parsing" file limits SHALL be checked before SheetJS is called." | PERMITTED (test-only addition; no production change in the commit for Stage A) | See the Stage-A assessment below. | No |

#### Req 1 / Stage-A assessment (separate from numeric boundaries)

- **What `stageAFallthrough.test.ts` proves:** for one small valid package: the valid baseline reaches SheetJS once with exactly the validated bytes; a pre-aborted signal gives a typed import error with 0 SheetJS calls; empty, signature-only and tiny inputs give typed errors; 16 bytes appended after the end-of-central-directory record are rejected; a set of truncated prefixes are each rejected with a typed error and 0 SheetJS calls; 400 fast-check runs of 1–4 random byte XOR edits each end either in a typed import error with 0 SheetJS calls, or in a pass with exactly 1 call.
- **What it does not prove:** the test title says "every truncation" but the loop steps by `floor(length/97)` bytes, so only about 98 prefix lengths are checked, not every length. The fuzz mutates one small fixture, uses uniform random positions, and accepts "clean pass" without checking that the accepted bytes are semantically valid. It does not exercise structure-aware mutations, large or highly compressed archives, memory bounds, ZIP64, or CFB/XLS input. The specific attack classes of Req 1.6 are covered by other tests (`tests/io/guards.test.ts`, Property 15 in `importWorkbook.test.ts`), not by this file. 400 random mutations are a regression check, not evidence of complete adversarial coverage.

#### Owner decisions (recorded after the first review pass)

- **D-02 approved:** non-finite SheetJS numbers and invalid dates reject the import via `ParseFailure`; no partial workbook or findings. A fail-closed project policy, not a claim that Req 1 mandates that exception type.
- **D-03 approved as an EXORCELL project interpretation:** finite numeric text converts; numeric text that converts to Infinity (`"1e400"`) gives `#VALUE!`; `"NaN"`/`"Infinity"` give `#VALUE!`; any non-zero numeric text below the worksheet minimum becomes +0 regardless of sign; exact text `"-0"` preserves -0. Not claimed to match Microsoft Excel in every edge case.
- **D-04 rule A:** any non-zero value with `0 < abs(x) < 2.22507385850721e-308` becomes +0 regardless of sign (imported values, numeric text, negative subnormal formula literals, non-zero computed results, non-zero decimal ROUND results converting to zero or a subnormal). **Rule B:** exact IEEE -0 is preserved where the result is exactly -0 (value -0, text `"-0"`, `ROUND(-0.1,0)`, an operation whose IEEE result is exactly -0).
- **Out-of-range literal** `1E+400` stays Unsupported (`parse-error:number-out-of-range`): owner-approved conservative interpretation, not a normative requirement.
- The earlier instruction to accept -0 for `=ROUND(-1E-320,330)` is superseded.

#### Sign investigation (Object.is) and findings

New file `tests/core/numericBoundaries.kiro.test.ts` (14 tests: 11 pass, 3 `it.fails` documenting mismatches). Every sign assertion uses `Object.is`; expectations follow rules A and B above.

| Case | Rule | Observed |
|---|---|---|
| exact `-0` stored (makeCell, import, `=A3`, `=A3*1`) | B | -0, matches |
| exact text `"-0"`, `" -0.0 "` | B | -0, matches |
| `excelRound(-0.1,0)`, `excelRound(-0,2)`, formula `=ROUND(-0.1,0)` | B | -0, matches |
| negative non-zero stored/imported subnormals (-5e-324, -1e-320, -MIN_NORMAL_F64), `=A4` | A | +0, matches |
| computed negative subnormal `=A1*A2` (-1e-200 × 1e-120) | A | +0, matches |
| `toNumber("-1e-320")`, `toNumber("-5e-324")`, `toNumber("1e-400")` | A | +0, matches |
| direct `excelRound(-1e-320,330)`, `excelRound(-5e-324,324)` | A | +0, matches |
| literals `=1E-320`/`=1E-400` (positive) | A | +0, matches |
| existing B14 `=-A7*A7` (exact IEEE -0 after underflow past subnormals) | B (existing test; the product is exactly -0 in IEEE) | -0, matches |
| **MISMATCH 1:** `toNumber("-1e-400")` | A (D-03) | **-0**, expected +0 |
| **MISMATCH 2:** `=ROUND(-1E-320,330)` | A | **-0**, expected +0 |
| **MISMATCH 3 (additional, found while applying rule A):** `=-1E-320`, `=-1E-400` | A | **-0**, expected +0 |

- **Cause of 2 and 3:** the literal is canonicalised to +0 first, then unary minus gives an exact -0, and ROUND preserves it. At function level `excelRound(-1e-320,330)` is +0. Cause of 1: `Number("-1e-400")` is -0 and `canonicalNumber` keeps an exact -0.
- **Reproductions:** `Object.is(toNumber('-1e-400'), -0)`; evaluator on `=ROUND(-1E-320,330)`, `=-1E-320`, `=-1E-400` → `Object.is(result, -0)`.
- All three are pinned with `it.fails` (they pass while the defect exists and fail once it is fixed). They are review findings; production code was not changed in K4 and each fix needs a separate, independently reviewed change tested against the approved domain. Values equal 0 and display as "0", so no detector finding is affected (not tested exhaustively).
- The first-pass "pinned current behaviour" test (-0 for `"-1e-400"`) was removed as superseded.

#### Coverage map (no duplication added)

- Overflow, ±MAX_VALUE, `num`, `fromCell`, text beyond range, literal beyond range, non-finite import, invalid date, ROUND invalid inputs/overflow: `numericBoundaries.test.ts`.
- ROUND required cases, counterexamples, signed zero, Property 17 against the independent oracle (all finite doubles, n in [-400, 400], exponent boundaries, 15-digit ties): `round.test.ts` with `roundOracle.ts`. The oracle file states and shows no `toPrecision`/`toExponential`; production `round.ts` reads the coefficient from the `toPrecision` string (a documented D-01 deviation from tech.md Steps 3–4, which would overflow near MAX_VALUE).
- Gaps filled by the new file: negative subnormal through `makeCell` and `importWorkbook`; exact -0 through import; exact text `"-0"`; negative text subnormal and underflow; formula-level negative subnormal results; literal sign behaviour; the formula form of the required ROUND case. Two small checks overlap `round.test.ts` on purpose (direct `excelRound(-1e-320,330)` and `excelRound(-0.1,0)`) to show the sign causes side by side.

#### Commands and results

- **First pass (before owner decisions):** focused vitest exit 0 (78 passed | 2 expected fail); `npm run build` exit 0; `check-network-csp.sh` exit 0; `npm test` exit 1 (19 of 20 files, 394 passed | 2 expected fail, 1 unhandled error: `Worker exited unexpectedly with signal SIGTERM during started state while running test file …/tests/io/sheetjs.test.ts`; cause unknown).
- **After owner decisions:** `npx vitest run tests/core/numericBoundaries.kiro.test.ts tests/core/numericBoundaries.test.ts tests/core/round.test.ts tests/io/importWorkbook.test.ts tests/io/stageAFallthrough.test.ts --reporter=verbose`: exit 0, 5 files, 81 passed | 3 expected fail (84).
- Final state (08:51 UTC): `npm run build` exit 0; `bash scripts/kiro-hooks/check-network-csp.sh` on that fresh build exit 0 (PASS, production CSP checks included); `git diff --check` exit 0.
- Commit SHA, push verification and CI result: see the follow-up line below (added after they occur).
- **Owner-authorized K4-only CI-first exception:** the local `npm test` failure above is not a pass and was not rerun. Full GitHub Actions CI on the pushed commit remains mandatory.
- **Hooks:** no hook execution was observed.

#### Verdict and remaining decisions

- No evidence that `abe7611` breaks a REQUIRED rule: overflow, ±MAX_VALUE, non-finite ROUND inputs, subnormal-to-+0 for stored values and ROUND function inputs, and exact -0 preservation behave as specified.
- Against the owner-approved rule A, three negative-underflow paths still produce -0 (MISMATCH 1–3). Separate production fixes are required.
- Stage-A coverage limit: the title "every truncation" overstates the loop, which steps by `floor(length/97)` and samples about 98 prefix lengths rather than every length (see the Stage-A assessment). The existing file was not modified.
- **K4 commit / push:** `1f539ffc8fb82ac1aa780f9fda59353c3c7a0434` (test + this entry; staged `git diff --cached --check` exit 0; exactly two files staged). `git push -u origin kiro/k4-review-abe7611` created the new remote branch and `git ls-remote` shows the same SHA. No PR opened, `main` untouched. This line was added in a second, log-only commit; CI must pass on the final branch head.
