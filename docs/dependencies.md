# EXORCELL — Dependency Record

**Last updated:** 2026-12-07 (EXORCELL 1.0.0 release hardening)

This file records all direct dependencies: version, license, source, and integrity evidence. It must be updated whenever a dependency is added, removed, or version-bumped. Dev-only test tools are listed separately from runtime dependencies.

**Application package version:** `1.0.0` in `package.json` and `package-lock.json`, aligned with `src/ui/App.tsx` `APP_VERSION`. No runtime dependency was added or version-bumped in the 2026-12-07 hardening pass. SheetJS remains pinned to the official CDN tarball with the SHA-512 integrity recorded below; it is not part of npm registry inventory for `npm audit`.

---

## Runtime dependencies

These are the packages listed under `dependencies` in `package.json`. Being listed as a runtime dependency means the package is installed and available, not that it is currently imported by the application build.

**Included in the production bundle (implementation on branch `claude/mvp`):**
- `react`, `react-dom`: the UI (`src/main.tsx`, `src/ui/`).
- `xlsx` (SheetJS): imported only by the analysis worker (`src/worker/analyze.worker.ts`), which is inlined into the main bundle with `?worker&inline`. It reads workbooks only after the Stage-A gate passes and writes the in-browser replicas.
- `saxes` (+ its dependency `xmlchars`): imported by `src/io/xml.ts` for OOXML manifest semantic validation (K5). Runs in the analysis worker; no network, no WASM.
- `@zip.js/zip.js`: imported by `src/io/guards.ts` from `@zip.js/zip.js/lib/zip-core-native.js` (native core, `useWebWorkers: false`), so no WASM or nested worker asset is used.

### react `18.3.1`
- **License:** MIT
- **Source:** npm registry (`https://registry.npmjs.org/react/-/react-18.3.1.tgz`)
- **Notes:** UI framework. Required peer of `react-dom`.

### react-dom `18.3.1`
- **License:** MIT
- **Source:** npm registry (`https://registry.npmjs.org/react-dom/-/react-dom-18.3.1.tgz`)
- **Notes:** React DOM renderer.

### xlsx `0.20.3` (SheetJS Community Edition)
- **License:** Apache-2.0
- **Source:** Official SheetJS CDN tarball — `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`
- **npm integrity (SHA-512, from `package-lock.json`):**
  `sha512-oLDq3jw7AcLqKWH2AhCpVTZl8mf6X2YReP+Neh0SJUzV/BdZYjth94tG5toiMB1PPrYtxOCfaoUCkvtuH+3AJA==`
- **Installation note:** Installed exclusively from the official CDN tarball, NOT from the public npm registry (which hosts an outdated copy). `package-lock.json` records the CDN URL and the SHA-512 integrity hash.
- **Security advisories (independent check):**
  - CVE-2023-30533: affected releases through 0.19.2; remediation stated as 0.19.3 or later. Selected 0.20.3 is above the stated fixed-version threshold.
  - CVE-2024-22363: affected releases through 0.20.1; remediation stated as 0.20.2 or later. Selected 0.20.3 is above the stated fixed-version threshold.
  - `npm audit` advisory coverage: npm audit queries the npm registry advisory database by package name and version. The CDN tarball is resolved from `cdn.sheetjs.com`, not the npm registry. It is not confirmed that the CDN tarball is covered by npm audit advisory lookups. The independent advisory check above is therefore retained as the primary SheetJS security reference.

### saxes `6.0.0` (K5, OOXML manifest XML parser)
- **License:** ISC (permissive OSI license). Transitive: `xmlchars` `2.2.0`, MIT, no dependencies.
- **Source:** npm registry. Pinned exactly in `package.json`; integrity in `package-lock.json`:
  `sha512-xAg7SOnEhrm5zI3puOOKyy1OMcMlIJZYNJY7xLBwSze0UjhPLnWfj2GF2EpT0jmzaJKIWKHLsaSSajf35bcYnA==` (xmlchars: `sha512-JZnDKK8B0RCDw84FNdDAIpZK+JuJw+s7Lz8nksI7SIuU3UXJJslUthsi+uWBUYOwPFwW7W7PRLRfUKpxjtjFCw==`).
- **Why this parser:** strict XML 1.0 well-formedness, built-in XML Namespaces processing (`xmlns: true` gives each element and attribute its namespace URI, so Transitional vs Strict is decided by URI, never by prefix), pure JavaScript with no I/O (works in a Worker under the existing CSP, no network, no WASM), event-based so EXORCELL can enforce its own depth/element/attribute caps while parsing. It never fetches external entities and never expands DTD-declared entities; EXORCELL additionally rejects any DOCTYPE. Rejected alternatives: the browser `DOMParser` (not available in Workers), `fast-xml-parser` (no real namespace resolution), `@xmldom/xmldom` (DOM tree, DTD/entity handling surface), hand-written or regex parsing (not acceptable).
- **Maintenance status (honest note):** last release 6.0.0 on 2022-05-17; the project is stable and widely used (it is jsdom's XML parser) but is not actively developed. `npm audit` reports 0 vulnerabilities at this lock. Review again before any production re-enable.
- **Limits enforced by EXORCELL around it:** 1 Mi characters per part, depth 64, 100,000 elements, 64 attributes per element (`src/io/xml.ts`).

### @zip.js/zip.js `2.25.1`
- **License:** BSD-3-Clause
- **Source:** npm registry
- **npm integrity (SHA-512, from `package-lock.json`):**
  `sha512-/ZRBU5LNmnmj/4SGnvSmYe5UMavqeOg4MvfoMhAr0CRQGpRITwOJ8QD+9ppCIEkuzXJVDz0pIc8ZHCXoKCio1Q==`
- **Notes:** ZIP validation candidate. No production `dependencies` in its `package.json` (reviewed at tag `v2.25.1`). Import via `@zip.js/zip.js/lib/zip-core-native.js` to avoid the WASM/ZipFS build. See `tech.md` for integration requirements. K5 (2026-12-04) added semantic OOXML validation, mid-entry cancellation, a 16 KiB `chunkSize` memory control, measured Stage-A peak memory and an initial-load network audit (see `docs/k5-security-evidence.md`). Acceptance is still not granted: the memory bound of the SheetJS parse phase is unresolved and no independent review has happened. **Direct user-file XLSX/XLS import is disabled in the application until these gates are independently accepted.** The CFB/BIFF recognizer is preliminary and is not a substitute for a separate adversarial XLS acceptance review.

---

## Development-only dependencies

These are used for type-checking, testing, and building only. They are absent from the production bundle.

### vite `8.4.0`
- **License:** MIT
- **Source:** npm registry
- **Notes:** Build tool (Vite 8, Rolldown/Oxc-based). `?worker&inline` embeds the analysis worker into the main bundle as a Blob URL. No separate worker script is emitted. Version updated from the originally planned 5.x to 8.4.0 per owner authorization (security-driven update, 2026-12-02).

### @vitejs/plugin-react `6.3.0`
- **License:** MIT
- **Source:** npm registry
- **Notes:** React fast-refresh plugin for Vite. Peer dependency requires Vite `^8.0.0`; compatible with Vite 8.4.0.

### typescript `5.7.3`
- **License:** Apache-2.0
- **Source:** npm registry
- **Notes:** TypeScript compiler. `strict: true` enforced in `tsconfig.json`.

### @types/react `18.3.17`
- **License:** MIT
- **Source:** npm registry (DefinitelyTyped)
- **Notes:** TypeScript type definitions for React 18.

### @types/react-dom `18.3.5`
- **License:** MIT
- **Source:** npm registry (DefinitelyTyped)
- **Notes:** TypeScript type definitions for React DOM 18.

### @types/node `24.19.4`
- **License:** MIT
- **Source:** npm registry (DefinitelyTyped); depends on `undici-types` `7.24.6` (MIT).
- **Notes:** **Dev-only** Node type definitions for `tsconfig.node.json` (Vite/Playwright configs, `scripts/`, `bench/`). `tsconfig.json` restricts browser code to `vite/client` types. Added 2026-12-02 by Claude; the lockfile change was limited to these two entries.

### vitest `5.1.2`
- **License:** MIT
- **Source:** npm registry
- **Notes:** Unit and property test runner. `vitest run --passWithNoTests` is used so an empty Task 1 test suite does not cause build failure. Requires Node `^22.12.0 || ^24.0.0 || >=26.0.0`.

### fast-check `3.23.2`
- **License:** MIT
- **Source:** npm registry
- **Notes:** Property-based testing library. **Dev-only.** Must never be imported by application code or bundled into the production build. Verified absent from `dist/` after production build.

### @playwright/test `1.65.2`
- **License:** Apache-2.0
- **Source:** npm registry
- **Notes:** Browser E2E testing. Used for network-silence, cancellation, and replica flows (Task 12). Not run in Task 1.

---

## npm audit result (Task 1 scaffold, 2026-12-02)

```
{
  "vulnerabilities": {},
  "metadata": {
    "vulnerabilities": { "info": 0, "low": 0, "moderate": 0, "high": 0, "critical": 0, "total": 0 },
    "dependencies": { "prod": 8, "dev": 73, "optional": 29, "peer": 0, "total": 80 }
  }
}
```

Zero vulnerabilities found at any severity level. No STOP conditions triggered.

**SheetJS CDN tarball audit coverage limitation:** `npm audit` queries the npm registry advisory database. The SheetJS package is resolved from `cdn.sheetjs.com`, not the npm registry. It is not confirmed that the CDN tarball falls within npm audit's effective advisory report. The independent SheetJS advisory check in the section above is retained as the primary reference.
