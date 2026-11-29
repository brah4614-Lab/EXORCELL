---
inclusion: always
---

# Project structure

```
/
├── .kiro/                    # Kiro specs, steering, hooks. Never add to .gitignore.
├── LICENSE                   # MIT
├── README.md
├── package.json              # exact (pinned) dependency versions and npm scripts
├── package-lock.json         # committed; pins dependency integrity
├── vite.config.ts            # build config; injects the CSP into the production build only
├── index.html
├── demo-files/               # replica files written by `npm run replicas` (for download/inspection only)
├── src/
│   ├── demo/
│   │   └── replicas.ts       # builds replica workbooks in memory (used by the app AND the script)
│   ├── core/
│   │   ├── model.ts          # read-only WorkbookModel/Sheet classes (private #cells), frozen CellModel, Overlay
│   │   ├── a1.ts             # A1 <-> (row, col) conversion, range parsing/formatting
│   │   ├── r1c1.ts           # relative R1C1 normalization of formulas
│   │   ├── parser/           # formula tokenizer + parser -> AST
│   │   ├── evaluator/        # AST interpreter for the supported subset
│   │   └── deps.ts           # dependency graph (precedents / dependents)
│   ├── io/
│   │   ├── fileType.ts       # ZIP/CFB container + XLSX OOXML / XLS BIFF structure validation
│   │   ├── guards.ts         # staged limits + bounded ZIP inflate, CRC and structural checks
│   │   ├── importWorkbook.ts # SheetJS -> WorkbookModel
│   │   └── sourceCsv.ts      # source-file parsing for truncation comparison
│   ├── findings/
│   │   ├── types.ts          # Finding, Confidence, Evidence, SuggestedFix
│   │   └── ids.ts            # deterministic finding IDs
│   ├── detectors/
│   │   ├── rangeGhost.ts
│   │   ├── imposterCell.ts
│   │   ├── truncation.ts
│   │   ├── rules.ts          # Broken Rule: static checks + fast-check search
│   │   └── index.ts          # runs all detectors, sorts findings deterministically
│   ├── worker/
│   │   ├── analyze.worker.ts # imported with ?worker&inline; self-contained, posts { kind: 'ready' }
│   │   └── client.ts         # WorkerClient: requestId, terminate-and-recreate cancel, stale-result filter
│   └── ui/
│       ├── App.tsx
│       ├── DropZone.tsx
│       ├── Grid.tsx          # virtualized haunted grid
│       ├── FindingList.tsx
│       ├── FindingCard.tsx
│       ├── FixPreview.tsx
│       ├── RuleEditor.tsx
│       ├── SourceCompare.tsx
│       └── theme.css
├── bench/
│   ├── generate.ts           # seeded generator of clean + planted-bug workbooks
│   ├── groundTruth.ts
│   └── run.ts                # computes TP/FP/FN, precision, recall per detector
├── scripts/
│   └── makeReplicas.ts       # writes src/demo/replicas.ts output to demo-files/
├── tests/                    # mirrors src/ ; *.test.ts and *.prop.test.ts
│   └── e2e/                  # Playwright: network silence, replica flows
└── docs/
    ├── benchmark-results.md
    ├── dependencies.md
    ├── sources.md            # verified sources for the historical cases
    ├── spec-changelog.md     # revisions of the Kiro spec
    └── kiro-usage.md         # notes for the Devpost "How we used Kiro" write-up
```

Naming: detectors export `detect<Name>(model, options): Finding[]`. Property tests live in `*.prop.test.ts`.
