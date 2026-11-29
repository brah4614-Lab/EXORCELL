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

There are no application installation or run instructions yet because the application has not been implemented. Development instructions will be added when the implementation toolchain and source structure are established.

## Important Notice

EXORCELL is currently a project in specification and design. Do not use this repository as evidence of a production-ready application, validated detection accuracy, or completed security certification.

---

*EXORCELL — private, local-first spreadsheet auditing.*
