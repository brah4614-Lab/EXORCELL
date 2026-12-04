// Non-destructive fix preview: apply a finding's suggested fix to a copy-on-write Overlay,
// recompute only the affected cells (the dependents cone) and re-run the detector.
import { addr, parseA1 } from '../core/a1.ts';
import { DependencyGraph } from '../core/deps.ts';
import { Evaluator, cellKey } from '../core/evaluator/evaluator.ts';
import { displayValue, fromCell } from '../core/evaluator/values.ts';
import { Overlay, type WorkbookView } from '../core/model.ts';
import type { Finding } from '../findings/types.ts';
import { runDetector } from './index.ts';

export interface CellChange {
  readonly sheet: string;
  readonly cell: string;
  readonly beforeFormula?: string;
  readonly afterFormula?: string;
  readonly before: string;
  readonly after: string;
}

export interface FixPreviewResult {
  readonly findingId: string;
  readonly changes: readonly CellChange[];
  /** Total number of affected cell changes, including changes omitted from the bounded preview. */
  readonly totalChanges: number;
  /** True when totalChanges exceeds MAX_CHANGES and the displayed table is only a partial preview. */
  readonly truncated: boolean;
  readonly findingResolved: boolean;
  readonly remainingAtAnchor: readonly string[];
}

const MAX_CHANGES = 200;

export function previewFix(model: WorkbookView, finding: Finding): FixPreviewResult {
  const fix = finding.suggestedFix;
  if (!fix) throw new Error('This finding has no suggested fix.');
  const at = parseA1(fix.cell);
  if (!at) throw new Error(`Bad fix cell ${fix.cell}`);
  const sheet = model.sheet(finding.sheet);
  const original = sheet?.getCell(at.row, at.col);
  const newFormula = fix.to.startsWith('=') ? fix.to.slice(1) : undefined;
  const overlay = new Overlay(model, [{
    sheet: finding.sheet,
    cell: newFormula !== undefined
      ? { row: at.row, col: at.col, value: original?.value ?? null, formula: newFormula }
      : { row: at.row, col: at.col, value: Number(fix.to) },
  }]);

  // Recompute the changed cell and every cell that depends on it, in dependency order.
  const graph = new DependencyGraph(overlay);
  const cone = graph.dependentsClosure([{ sheet: finding.sheet, row: at.row, col: at.col }]);
  const inCone = new Set(cone.map((c) => cellKey(c.sheet, c.row, c.col)));
  const before = new Evaluator(model);
  const after = new Evaluator(overlay, { cone: (s, r, c) => inCone.has(cellKey(s, r, c)) });
  const changes: CellChange[] = [];
  let totalChanges = 0;
  for (const c of cone) {
    const b = c.sheet === finding.sheet && c.row === at.row && c.col === at.col
      ? fromCell(original?.value)
      : before.cellValue(c.sheet, c.row, c.col);
    const a = after.cellValue(c.sheet, c.row, c.col);
    const bCell = model.sheet(c.sheet)?.getCell(c.row, c.col);
    const aCell = overlay.sheet(c.sheet)?.getCell(c.row, c.col);
    const isFixCell = c.sheet === finding.sheet && c.row === at.row && c.col === at.col;
    if (!isFixCell && displayValue(b) === displayValue(a)) continue;
    totalChanges++;
    if (changes.length >= MAX_CHANGES) continue;
    changes.push(Object.freeze({
      sheet: c.sheet, cell: addr(c.row, c.col),
      ...(bCell?.formula !== undefined ? { beforeFormula: `=${bCell.formula}` } : {}),
      ...(aCell?.formula !== undefined ? { afterFormula: `=${aCell.formula}` } : {}),
      before: displayValue(b), after: displayValue(a),
    }));
  }

  const remaining = runDetector(finding.detector, overlay).filter((f) => f.sheet === finding.sheet && f.anchor === finding.anchor);
  return Object.freeze({
    findingId: finding.id,
    changes: Object.freeze(changes),
    totalChanges,
    truncated: totalChanges > MAX_CHANGES,
    findingResolved: remaining.length === 0,
    remainingAtAnchor: Object.freeze(remaining.map((f) => f.id)),
  });
}
