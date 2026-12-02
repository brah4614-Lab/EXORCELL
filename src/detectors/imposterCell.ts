// Detector 2: Imposter Cell. In a formula run (>= 3 contiguous non-empty cells, formula
// density >= 2/3) with a majority R1C1 pattern shared by >= 2/3 of its formulas, report
// formulas with another pattern and numeric constants whose nearest formula neighbours on
// both sides (within 2 cells) have the majority pattern. Column scans win over row scans.
import { addr } from '../core/a1.ts';
import type { CellModel, SheetView, WorkbookView } from '../core/model.ts';
import { isEmptyCell } from '../core/model.ts';
import { formatFormula, shiftAst } from '../core/parser/format.ts';
import { findingId } from '../findings/ids.ts';
import type { Finding } from '../findings/types.ts';
import { aggregateOf, overlaps } from './aggregates.ts';

type Axis = 'col' | 'row';

/**
 * A total/subtotal aggregate whose range lies along this line and overlaps the sequence
 * ends a sequence instead of joining it (the same rule as Range Ghost, Requirement 4.6).
 */
function isTotalFor(cell: CellModel, sheet: SheetView, axis: Axis, line: number, seq: CellModel[]): boolean {
  const a = aggregateOf(cell, sheet.name);
  if (!a || seq.length === 0) return false;
  const first = axis === 'col' ? seq[0].row : seq[0].col;
  const last = axis === 'col' ? seq[seq.length - 1].row : seq[seq.length - 1].col;
  return axis === 'col' ? overlaps(a, first, last, line, line) : overlaps(a, line, line, first, last);
}

function sequences(sheet: SheetView, axis: Axis, line: number): CellModel[][] {
  const cells = (axis === 'col' ? sheet.cellsInColumn(line) : sheet.cellsInRow(line)).filter((c) => !isEmptyCell(c));
  const out: CellModel[][] = [];
  let cur: CellModel[] = [];
  let prev = -2;
  const flush = () => { if (cur.length) out.push(cur); cur = []; };
  for (const c of cells) {
    const i = axis === 'col' ? c.row : c.col;
    if (i !== prev + 1) flush();
    else if (isTotalFor(c, sheet, axis, line, cur)) { flush(); prev = i; continue; } // total excluded
    cur.push(c);
    prev = i;
  }
  if (cur.length) out.push(cur);
  return out;
}

interface Flag { cell: CellModel; kind: 'inconsistent' | 'hardcoded'; run: CellModel[]; pattern: string; model: CellModel; shared: number; axis: Axis }

function analyzeRun(run: CellModel[], axis: Axis): Flag[] {
  const formulas = run.filter((c) => c.formula !== undefined);
  if (run.length < 3 || formulas.length * 3 < run.length * 2) return [];
  const counts = new Map<string, number>();
  for (const f of formulas) counts.set(f.pattern!, (counts.get(f.pattern!) ?? 0) + 1);
  let best = '';
  let bestCount = 0;
  for (const [p, n] of [...counts].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (n > bestCount) { best = p; bestCount = n; }
  }
  if (bestCount < 2 || bestCount * 3 < formulas.length * 2) return [];
  const model = formulas.find((f) => f.pattern === best)!;
  const flags: Flag[] = [];
  run.forEach((c, i) => {
    if (c.formula !== undefined) {
      if (c.pattern !== best) flags.push({ cell: c, kind: 'inconsistent', run, pattern: best, model, shared: bestCount, axis });
      return;
    }
    if (typeof c.value !== 'number') return;
    const near = (dir: -1 | 1): CellModel | undefined => {
      for (let d = 1; d <= 2; d++) {
        const n = run[i + dir * d];
        if (!n) return undefined;
        if (n.formula !== undefined) return n;
      }
      return undefined;
    };
    const before = near(-1);
    const after = near(1);
    if (before?.pattern === best && after?.pattern === best) {
      flags.push({ cell: c, kind: 'hardcoded', run, pattern: best, model, shared: bestCount, axis });
    }
  });
  return flags;
}

export function detectImposterCell(model: WorkbookView): Finding[] {
  const findings: Finding[] = [];
  for (const sheet of model.sheets()) {
    const flagged = new Map<string, Flag>();
    const scan = (axis: Axis, lines: Iterable<number>) => {
      for (const line of lines) {
        for (const run of sequences(sheet, axis, line)) {
          for (const f of analyzeRun(run, axis)) {
            const k = addr(f.cell.row, f.cell.col);
            if (!flagged.has(k)) flagged.set(k, f); // column scan runs first and wins
          }
        }
      }
    };
    const cols = new Set<number>();
    const rows = new Set<number>();
    for (const c of sheet.entries()) { cols.add(c.col); rows.add(c.row); }
    scan('col', [...cols].sort((a, b) => a - b));
    scan('row', [...rows].sort((a, b) => a - b));
    for (const [anchor, f] of flagged) findings.push(toFinding(sheet, anchor, f));
  }
  return findings;
}

function toFinding(sheet: SheetView, anchor: string, f: Flag): Finding {
  const expectedAst = shiftAst(f.model.ast!, f.cell.row - f.model.row, f.cell.col - f.model.col);
  const expected = `=${formatFormula(expectedAst)}`;
  const actual = f.cell.formula !== undefined ? `=${f.cell.formula}` : String(f.cell.value);
  const sharing = f.run.filter((c) => c.pattern === f.pattern).map((c) => addr(c.row, c.col));
  const confidence = f.shared >= 6 ? 'HIGH' : 'MEDIUM';
  const line = f.axis === 'col' ? 'column' : 'row';
  const explanation = f.kind === 'inconsistent'
    ? `${anchor} holds ${actual}, but ${f.shared} neighbouring cells in this ${line} follow the pattern ${expected} would have here. It may have been edited or copied wrongly.`
    : `${anchor} holds the typed number ${actual} in the middle of a run of formulas; the pattern would compute ${expected} here. A formula may have been overwritten by a fixed value.`;
  return Object.freeze({
    id: findingId('imposter-cell', sheet.name, anchor, f.kind),
    detector: 'imposter-cell',
    kind: f.kind,
    confidence,
    sheet: sheet.name,
    anchor,
    cells: Object.freeze([anchor, ...sharing]),
    title: f.kind === 'inconsistent' ? 'Imposter Cell: formula breaks the pattern' : 'Imposter Cell: hard-coded value in a formula run',
    explanation,
    evidence: Object.freeze({
      kind: f.kind, actual, expectedFormula: expected, majorityPatternR1C1: f.pattern,
      cellsSharingPattern: sharing, runLength: f.run.length, scan: line,
    }),
    suggestedFix: Object.freeze({ cell: anchor, from: actual, to: expected }),
  });
}
