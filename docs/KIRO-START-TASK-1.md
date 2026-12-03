# Kiro IDE kickoff — Task 1 only

Copy the prompt below into the EXORCELL project chat in Kiro IDE. The prompt authorizes implementation of task 1 only.

```text
You are working on EXORCELL for the Kiroween 2026 hackathon. The project owner has explicitly approved specification baseline r2.7 and authorized task 1 (project scaffold) only.

GOVERNANCE AND BRANCH
- Work only on branch: implementation/mvp-2026-12-01.
- The frozen specification snapshot is: baseline/r2.7-approved-2026-12-01.
- Do not modify the baseline branch or any .kiro specification/steering file.
- Before editing, run and report: git branch --show-current, git status --short, and git log -1 --oneline. Confirm the current branch is the implementation branch and inspect the starting commit against the approved baseline.
- Do not discard or overwrite pre-existing local changes. If the working tree contains unexpected changes or the branch is wrong, stop and report instead of switching destructively.
- Do not work on main, merge anything to main, change repository visibility, deploy, publish a video, or submit to Devpost.

READ FIRST
Read these files completely before implementation:
- .kiro/steering/product.md
- .kiro/steering/tech.md
- .kiro/steering/structure.md
- .kiro/specs/exorcell-mvp/requirements.md
- .kiro/specs/exorcell-mvp/design.md
- .kiro/specs/exorcell-mvp/tasks.md
- docs/REVIEW-R2.7.md
- docs/STATUS-2026-12-01.md
- docs/spec-changelog.md
- docs/kiro-usage.md

APPROVED SCOPE
- The MVP has exactly three detectors: Range Ghost, Imposter Cell, and Truncation Wraith.
- Broken Rule and patched-workbook download are not part of the approved MVP. Do not create RuleEditor, rules.ts, searchRule worker messages, or related runtime functionality.
- fast-check is a development-only property-testing dependency. It must not be imported by application code or bundled into production.
- Fix preview remains in scope and must remain non-destructive.
- The XLSX import path must remain closed until the complete Stage-A guard and all adversarial tests pass. A size-only stub is forbidden. Never pass unvalidated XLSX bytes to SheetJS.
- Keep the project browser-local and static. No backend, database, analytics, telemetry, cloud workbook upload, or remote workbook processing.

TASK 1 — SCAFFOLD ONLY
Implement only task 1 in .kiro/specs/exorcell-mvp/tasks.md:
1. Create the Vite + React + TypeScript project with strict TypeScript settings. Select and pin an exact Vite 5.x patch version and exact dependency versions; record versions and licenses in docs/dependencies.md.
2. Add Vitest, fast-check (dev dependency only), and Playwright as development tools. Ensure fast-check is not imported by application/runtime modules.
3. Add SheetJS Community Edition from the official SheetJS CDN tarball at an exact pinned version, with package-lock.json and integrity recorded.
4. Add @zip.js/zip.js version 2.25.1 (BSD-3-Clause) as specified. Do not substitute the package-root WASM/ZipFS entry point for the required native-core entry point in application code; task 1 is dependency/scaffold work only.
5. Add the MIT LICENSE, README.md stub, docs/dependencies.md, and preserve all existing specification/review/status/session-log documents.
6. Ensure .kiro/ is committed and is not excluded by .gitignore.
7. Inspect the generated runtime for ?worker&inline using the exact pinned Vite version before accepting the CSP assumption. Production CSP must match .kiro/steering/tech.md exactly, including connect-src 'none' and worker-src blob:. Do not add data: or 'unsafe-inline' to worker-src and do not weaken the no-network policy. If the runtime behavior cannot be verified in this task, record the blocker and do not claim the CSP/worker integration is verified.
8. Create the Kiro hooks defined in task 1 and the design document: tests for core/detector saves; benchmark hook for bench/detector saves; CSP/no-network check for src/index.html/runtime changes; dependency-documentation reminder when package.json or package-lock.json changes.

SCOPE LIMIT
- Do not start task 2 or later.
- Do not implement formula parsing, workbook importing, ZIP parsing, detectors, UI features, worker logic, replicas, evaluator functions, or deployment.
- Do not add a temporary or placeholder XLSX import path.
- Do not make commits to the baseline branch. Do not merge or publish.

VALIDATION
- Run the scaffold's clean install and production build using the pinned lockfile.
- Run available scaffold tests and report if no tests exist yet; do not invent a test pass.
- Inspect the built output for accidental network/runtime dependencies and verify that fast-check is absent from production output.
- Verify .kiro remains tracked and package-lock.json is present and reproducible.
- Report exact commands, exit codes and outputs. Mark unperformed checks as NOT RUN.

KIRO SESSION LOG — REQUIRED
- Append a factual session entry to docs/kiro-usage.md during this session.
- Record the date/time (Riyadh), task 1, this prompt or a faithful summary, files changed, Kiro hooks created, commands/tests actually run, actual results, commit SHA (if any), and unresolved items.
- Do not fabricate Kiro actions, test results, or completion. Do not record secrets.
- Before finishing, compare every change with task 1 acceptance criteria and provide a concise evidence-based completion report.

Stop after task 1. Wait for the project owner to authorize task 2.
```
