# EXORCELL

**A local-first spreadsheet auditing and anomaly-detection application.**

EXORCELL is being designed to help users inspect spreadsheet data, identify potential anomalies, and understand data-quality issues while keeping spreadsheet processing inside the user's browser.

> **Project status:** Specification phase. Application implementation has not started.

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
| Product and technical specifications | In progress / under review |
| Architecture | Defined for the current MVP |
| Application source code | Not started |
| Automated application tests | Not yet applicable |
| Deployment | Not deployed |

## Repository Scope

This repository is dedicated to EXORCELL. Its specifications, implementation, tests, and project decisions are maintained independently from other projects.

The current milestone is to complete and validate the specification baseline before implementation begins.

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
| `npm test` | Unit and property tests (Vitest) |
| `npm run test:e2e` | Playwright E2E tests against `vite preview` (requires a production build first) |
| `npm run bench` | Benchmark run (writes `docs/benchmark-results.md`) |
| `npm run replicas` | Write demo replica files to `demo-files/` |

### Production build and CSP

The production build (`npm run build`) injects the Content Security Policy meta tag into `dist/index.html`. The source `index.html` and dev server do not include the CSP (the dev server needs WebSocket for HMR).

The approved CSP:
```
default-src 'self'; connect-src 'none'; script-src 'self'; worker-src blob:; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'
```

`connect-src 'none'` blocks all network requests after the page loads. The analysis Web Worker is inlined into the main bundle as a Blob URL (`worker-src blob:`); no worker script is fetched.

### Architecture notes

- All spreadsheet processing runs in the browser. No file is uploaded to a server.
- The analysis Web Worker is embedded in the main bundle via Vite `?worker&inline`.
- Demo replica workbooks are generated in the browser from code, never fetched.
- `fast-check` (property-based testing) is a dev-only dependency and is never bundled into the production build.

See `docs/dependencies.md` for the full dependency record and license information.

## Important Notice

EXORCELL is currently a project in specification and design. Do not use this repository as evidence of a production-ready application, validated detection accuracy, or completed security certification.

---

*EXORCELL — private, local-first spreadsheet auditing.*
