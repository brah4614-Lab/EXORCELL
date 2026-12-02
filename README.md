# EXORCELL

**A local-first spreadsheet auditing and anomaly-detection application.**

EXORCELL is being designed to help users inspect spreadsheet data, identify potential anomalies, and understand data-quality issues while keeping spreadsheet processing inside the user's browser.

> **Project status:** Task 1 scaffold and toolchain established. Application features, detectors, production Worker, and XLSX import are not yet implemented.

## Project Goals

- Make spreadsheet auditing easier to understand and repeat.
- Detect suspicious patterns and data-quality issues for user review.
- Keep spreadsheet contents local to the browser during processing.
- Provide clear, explainable findings rather than silently changing source data.

## Privacy-First Architecture

The current MVP architecture is intentionally browser-based:

- Spreadsheet files are processed locally in the browser.
- The MVP does not require an application backend or database.
- Spreadsheet contents are not intended to be uploaded to a project server.
- Security controls, file-size limits, and safe parsing behavior are part of the specification.

These are architectural requirements and design goals; they are not yet claims about a released or deployed application.

## Current Status

| Area | Status |
|---|---|
| Product and technical specifications | Complete (r2.7, approved 2026-12-01) |
| Architecture | Defined for the current MVP |
| Task 1: scaffold and toolchain | Established — `package.json`, Vite 8.4.0 config, TypeScript, React scaffold, four Kiro hooks |
| Application source code | Not yet implemented — detectors, Worker, XLSX import, and UI are Task 2 and later |
| Automated application tests | No application test files yet — `--passWithNoTests` is not application test coverage |
| Playwright E2E | Not run — not applicable until application is implemented |
| Runtime browser network silence | Not verified — deferred to Task 12 |
| Deployment | Not deployed |

## Repository Scope

This repository is dedicated to EXORCELL. Its specifications, implementation, tests, and project decisions are maintained independently from other projects.

The current milestone is to build the application incrementally, starting from the established Task 1 scaffold.

## Development

### Requirements

- Node.js v22.12.0 or v24.x (see `docs/dependencies.md` for per-package engine requirements)
- npm 10+

### Setup

```sh
npm ci
```

SheetJS is installed from the official CDN tarball (`cdn.sheetjs.com`). The `package-lock.json` records the tarball URL and SHA-512 integrity hash. Do not install SheetJS from the public npm registry.

### Commands

| Command | Description |
|---|---|
| `npm run dev` | Local development server (Vite HMR; no CSP in dev mode) |
| `npm run build` | Type-check and production build to `dist/` |
| `npm run typecheck` | TypeScript type-check only (`tsc --noEmit`) |
| `npm test` | Unit and property tests (Vitest) — currently finds no application test files |
| `npm run test:e2e` | Playwright E2E tests against `vite preview` — not yet applicable; requires application implementation |

`npm run bench` and `npm run replicas` are planned commands defined in the specification. Their target source files (`bench/run.ts`, `scripts/makeReplicas.ts`) have not been created yet and these commands are not currently executable.

### Production build and CSP

The production build (`npm run build`) injects the Content Security Policy meta tag into `dist/index.html`. The source `index.html` and dev server do not include the CSP (the dev server needs WebSocket for HMR).

The approved CSP:
```
default-src 'self'; connect-src 'none'; script-src 'self'; worker-src blob:; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'
```

`connect-src 'none'` blocks fetch, XHR, WebSocket, and EventSource connections from page scripts. It does not govern worker script loading (covered by `worker-src`) or navigation. The analysis Web Worker is specified to be inlined into the main bundle as a Blob URL (`worker-src blob:`), so no worker script would be fetched from the network. **The application worker is not yet implemented**; only an isolated Vite 8.4.0 `?worker&inline` build fixture was inspected in Task 1 to confirm Blob URL embedding behavior.

### Architecture notes

The following describes the **intended architecture** as specified. None of these behaviors have been runtime-verified; application implementation begins in later tasks.

- All spreadsheet processing is designed to run in the browser. No file is uploaded to a server.
- The analysis Web Worker is specified to be embedded in the main bundle via Vite `?worker&inline`. An isolated build fixture confirmed Blob URL embedding at the static bundle level in Task 1; the application worker itself is not implemented.
- Demo replica workbooks are designed to be generated in the browser from code, never fetched.
- `fast-check` (property-based testing) is a dev-only dependency and is verified absent from the production bundle.
- `npm test` currently finds no application test files. `npm run test:e2e` (Playwright) was not run in Task 1.

See `docs/dependencies.md` for the full dependency record and license information.

## Important Notice

EXORCELL is currently a project in specification and design. Do not use this repository as evidence of a production-ready application, validated detection accuracy, or completed security certification.

---

*EXORCELL — private, local-first spreadsheet auditing.*
