// Detector 1: Range Ghost. An aggregate over a 1-D range whose numeric data block extends
// beyond the range. Total/subtotal aggregates overlapping the block end it and are never
// counted as excluded data. Confidence is HIGH when a sibling aggregate covers its own
// full block (Requirement 4.3), otherwise MEDIUM.
import { addr, formatRange } from '../core/a1.ts';
import type { CellModel, SheetView, WorkbookView } from '../core/model.ts';
import type { Node } from '../core/parser/ast.ts';
import { formatFormula } from '../core/parser/format.ts';
import { Evaluator, cellKey } from '../core/evaluator/evaluator.ts';
import { displayValue, isUnsupported, serializeValue } from '../core/evaluator/values.ts';
import { findingId } from '../findings/ids.ts';
import type { Finding } from '../findings/types.ts';
import { aggregateOf, overlaps, type AggregateInfo } from './aggregates.ts';

export interface RangeGhostOptions {
  /** Sheets whose calibration agreement is below 99%: impact numbers are labelled low confidence. */
  readonly lowConfidenceSheets?: ReadonlySet<string>;
  /** Compute before/after impact with the evaluator (default true). */
  readonly impact?: boolean;
}

interface Block { start: number; end: number } // along the axis, inclusive

const MAX_LISTED_CELLS = 5000;

/** Pre-indexed aggregates of one sheet, keyed by host cell. */
function indexAggregates(sheet: SheetView): Map<CellModel, AggregateInfo> {
  const out = new Map<CellModel, AggregateInfo>();
  for (const c of sheet.entries()) {
    const a = aggregateOf(c, sheet.name);
    if (a) out.set(c, a);
  }
  return out;
}

function isNumericData(cell: CellModel | undefined): boolean {
  return cell !== undefined && typeof cell.value === 'number';
}

/** Walks outward from the range along its axis while cells are numeric data. */
function dataBlock(sheet: SheetView, agg: AggregateInfo, aggIndex: Map<CellModel, AggregateInfo>): Block {
  const v = agg.axis === 'v';
  const fixed = v ? agg.c0 : agg.r0;
  const at = (i: number) => (v ? sheet.getCell(i, fixed) : sheet.getCell(fixed, i));
  let start = v ? agg.r0 : agg.c0;
  let end = v ? agg.r1 : agg.c1;
  const stops = (i: number, s: number, e: number): boolean => {
    const cell = at(i);
    if (!isNumericData(cell)) return true;
    const other = aggIndex.get(cell!);
    if (!other) return false;
    // A total/subtotal row whose range overlaps the current block ends it.
    return v ? overlaps(other, s, e, fixed, fixed) : overlaps(other, fixed, fixed, s, e);
  };
  while (start - 1 >= 0 && !stops(start - 1, start - 1, end)) start--;
  while (!stops(end + 1, start, end + 1)) end++;
  return { start, end };
}

/**
 * A single-cell range is 1-D along either axis: use the axis along which numeric data
 * continues (vertical first). 2-D ranges are out of scope.
 */
function orient(sheet: SheetView, agg: AggregateInfo, aggIndex: Map<CellModel, AggregateInfo>): AggregateInfo | null {
  if (agg.axis) return agg;
  if (agg.r0 !== agg.r1 || agg.c0 !== agg.c1) return null;
  for (const axis of ['v', 'h'] as const) {
    const cand = { ...agg, axis };
    const b = dataBlock(sheet, cand, aggIndex);
    const at = axis === 'v' ? agg.r0 : agg.c0;
    if (b.start !== at || b.end !== at) return cand;
  }
  return null;
}

export function detectRangeGhost(model: WorkbookView, options: RangeGhostOptions = {}): Finding[] {
  const findings: Finding[] = [];
  const evaluator = options.impact === false ? null : new Evaluator(model);
  for (const sheet of model.sheets()) {
    const aggIndex = indexAggregates(sheet);
    const blockCache = new Map<CellModel, Block>();
    // Sibling index: aggregates by (axis, host row or column, range start), so the sibling
    // check never rescans every aggregate on the sheet (task 6.0).
    const siblingIndex = new Map<string, [CellModel, AggregateInfo][]>();
    for (const [c, a] of aggIndex) {
      if (!a.axis) continue;
      const k = a.axis === 'v' ? `v|${c.row}|${a.r0}` : `h|${c.col}|${a.c0}`;
      (siblingIndex.get(k) ?? siblingIndex.set(k, []).get(k)!).push([c, a]);
    }
    const blockOf = (c: CellModel, a: AggregateInfo): Block => {
      let b = blockCache.get(c);
      if (!b) { b = dataBlock(sheet, a, aggIndex); blockCache.set(c, b); }
      return b;
    };
    for (const [cell, found] of aggIndex) {
      const agg = orient(sheet, found, aggIndex);
      if (!agg) continue;
      const v = agg.axis === 'v';
      const rStart = v ? agg.r0 : agg.c0;
      const rEnd = v ? agg.r1 : agg.c1;
      const block = blockOf(cell, agg);
      if (block.start === rStart && block.end === rEnd) continue;
      const sibKey = agg.axis === 'v' ? `v|${cell.row}|${agg.r0}` : `h|${cell.col}|${agg.c0}`;
      findings.push(buildFinding(model, sheet, cell, agg, block, siblingIndex.get(sibKey) ?? [], blockOf, evaluator, options));
    }
  }
  return findings;
}

function buildFinding(
  model: WorkbookView, sheet: SheetView, cell: CellModel, agg: AggregateInfo, block: Block,
  candidates: readonly [CellModel, AggregateInfo][], blockOf: (c: CellModel, a: AggregateInfo) => Block,
  evaluator: Evaluator | null, options: RangeGhostOptions,
): Finding {
  const v = agg.axis === 'v';
  const fixed = v ? agg.c0 : agg.r0;
  const pos = (i: number): [number, number] => (v ? [i, fixed] : [fixed, i]);
  const rStart = v ? agg.r0 : agg.c0;
  const rEnd = v ? agg.r1 : agg.c1;
  const excludedIdx: number[] = [];
  for (let i = block.start; i < rStart; i++) excludedIdx.push(i);
  for (let i = rEnd + 1; i <= block.end; i++) excludedIdx.push(i);
  const excluded = excludedIdx.map((i) => {
    const [r, c] = pos(i);
    const ex = sheet.getCell(r, c);
    return { cell: addr(r, c), value: ex?.value ?? null, formula: ex?.formula };
  });

  // Suggested range keeps the original $ markers; the start/end follow the original direction.
  const forward = v ? agg.start.row <= agg.end.row : agg.start.col <= agg.end.col;
  const [s, e] = forward ? [block.start, block.end] : [block.end, block.start];
  const newStart = v ? { ...agg.start, row: s } : { ...agg.start, col: s };
  const newEnd = v ? { ...agg.end, row: e } : { ...agg.end, col: e };
  const ast = cell.ast as Extract<Node, { type: 'call' }>;
  const oldRange = ast.args[0] as Extract<Node, { type: 'range' }>;
  const newRangeNode: Node = { type: 'range', sheet: oldRange.sheet, start: newStart, end: newEnd };
  const newAst: Node = { type: 'call', name: ast.name, args: [newRangeNode] };
  const rangeUsed = formatRange({ start: agg.start, end: agg.end });
  const suggestedRange = formatRange({ start: newStart, end: newEnd });

  // Sibling check: same row (column ranges) or same column (row ranges), parallel, same start.
  const siblings: { cell: string; range: string; coversFullBlock: boolean }[] = [];
  for (const [other, oa] of candidates) {
    if (other === cell || oa.axis !== agg.axis) continue;
    const ob = blockOf(other, oa);
    const os = v ? oa.r0 : oa.c0;
    const oe = v ? oa.r1 : oa.c1;
    siblings.push({ cell: addr(other.row, other.col), range: formatRange({ start: oa.start, end: oa.end }), coversFullBlock: ob.start === os && ob.end === oe });
  }
  siblings.sort((a, b) => (a.cell < b.cell ? -1 : 1));
  const confidence = siblings.some((x) => x.coversFullBlock) ? 'HIGH' : 'MEDIUM';

  const host = addr(cell.row, cell.col);
  const evidence: Record<string, unknown> = {
    function: agg.fn, formula: `=${cell.formula}`, rangeUsed, suggestedRange,
    excludedCount: excluded.length, excluded: excluded.slice(0, 200), siblings,
  };
  let impact: Finding['impact'];
  // Impact only when every involved formula (host, range and excluded cells) is supported.
  let supported = !cell.unsupported?.length;
  for (let i = block.start; i <= block.end && supported; i++) {
    const inv = sheet.getCell(...pos(i));
    if (inv?.unsupported?.length) supported = false;
  }
  if (evaluator && supported) {
    const before = evaluator.evaluateFormula(sheet.name, cell.row, cell.col);
    const after = new Evaluator(model, { overrides: new Map([[cellKey(sheet.name, cell.row, cell.col), newAst]]) })
      .cellValue(sheet.name, cell.row, cell.col);
    if (!isUnsupported(before) && !isUnsupported(after)) {
      const low = options.lowConfidenceSheets?.has(sheet.name) ?? false;
      impact = { cell: host, before: displayValue(before), after: displayValue(after), ...(low ? { lowConfidence: true } : {}) };
      evidence.currentResult = serializeValue(before);
      evidence.resultWithSuggestedRange = serializeValue(after);
    }
  }

  const rangeCells: string[] = [];
  for (let i = rStart; i <= rEnd && rangeCells.length < MAX_LISTED_CELLS; i++) rangeCells.push(addr(...pos(i)));
  const n = excluded.length;
  return Object.freeze({
    id: findingId('range-ghost', sheet.name, host, 'range-short'),
    detector: 'range-ghost',
    kind: 'range-short',
    confidence,
    sheet: sheet.name,
    anchor: host,
    cells: Object.freeze([host, ...rangeCells, ...excluded.slice(0, MAX_LISTED_CELLS).map((x) => x.cell)]),
    title: `Range Ghost: ${agg.fn} skips ${n} adjacent cell${n === 1 ? '' : 's'}`,
    explanation:
      `${host} computes ${agg.fn}(${rangeUsed}), but the numbers continue to ${suggestedRange}. ` +
      `${n} numeric cell${n === 1 ? ' is' : 's are'} left out of the result.` +
      (confidence === 'HIGH' ? ' A neighbouring formula in the same row covers its full block, so this looks like a slip.' : ''),
    evidence: Object.freeze(evidence),
    suggestedFix: Object.freeze({ cell: host, from: `=${cell.formula}`, to: `=${formatFormula(newAst)}` }),
    ...(impact ? { impact: Object.freeze(impact) } : {}),
  });
}
