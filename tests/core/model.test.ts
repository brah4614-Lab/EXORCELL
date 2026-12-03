import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { Overlay, WorkbookModel, type CellInput, type WorkbookView } from '../../src/core/model.ts';
import { runDetectors } from '../../src/detectors/index.ts';
import { previewFix } from '../../src/detectors/fixPreview.ts';
import { workbook } from '../helpers.ts';

function snapshot(wb: WorkbookView): string {
  return JSON.stringify(wb.sheets().map((s) => ({
    name: s.name, lastRow: s.lastRow, lastCol: s.lastCol,
    cells: [...s.entries()].map((c) => [c.row, c.col, c.value, c.formula ?? null, c.pattern ?? null]),
  })));
}

/** Attempts every mutation path reachable through the public API; returns nothing. */
function attemptMutations(wb: WorkbookModel): void {
  const tryIt = (fn: () => unknown) => { try { fn(); } catch { /* frozen: expected */ } };
  const anyWb = wb as unknown as Record<string, unknown>;
  tryIt(() => { anyWb.fileName = 'x'; });
  tryIt(() => { anyWb.sha256 = 'x'; });
  tryIt(() => { (anyWb.limits as Record<string, number>).maxRows = 1; });
  const sheets = wb.sheets() as unknown as unknown[];
  tryIt(() => sheets.push({}));
  tryIt(() => sheets.splice(0, 1));
  for (const s of wb.sheets()) {
    const anyS = s as unknown as Record<string, unknown>;
    tryIt(() => { anyS.name = 'x'; });
    tryIt(() => { anyS.lastRow = 99; });
    for (const getter of [() => s.cellsInRow(0), () => s.cellsInColumn(0), () => s.rowIndexes(), () => [...s.entries()]]) {
      const arr = getter() as unknown as unknown[];
      tryIt(() => arr.push({}));
      tryIt(() => arr.splice(0, arr.length));
      tryIt(() => { (arr as unknown as { length: number }).length = 0; });
    }
    for (const c of s.entries()) {
      const anyC = c as unknown as Record<string, unknown>;
      tryIt(() => { anyC.value = 123456; });
      tryIt(() => { anyC.formula = 'HACK()'; });
      tryIt(() => { delete anyC.pattern; });
      if (c.value && typeof c.value === 'object') tryIt(() => { (c.value as Record<string, string>).error = 'x'; });
      if (c.ast) tryIt(() => { (c.ast as unknown as Record<string, unknown>).type = 'num'; });
      for (const m of ['set', 'delete', 'clear'] as const) {
        tryIt(() => (anyC as unknown as Record<string, () => void>)[m]?.());
      }
    }
  }
}

const cellArb: fc.Arbitrary<CellInput> = fc.record({
  row: fc.integer({ min: 0, max: 30 }),
  col: fc.integer({ min: 0, max: 6 }),
  value: fc.oneof(fc.integer({ min: -9, max: 99 }), fc.constantFrom('x', true, null), fc.constant({ error: '#N/A' })),
}).chain((c) => fc.oneof(
  fc.constant(c),
  fc.constantFrom('SUM(A1:A5)', 'A1*2', 'IF(A1>1,1,2)', 'NOPE(1)').map((f) => ({ ...c, formula: f })),
));

describe('Property 10: non-mutation', () => {
  it('the model is unchanged after analysis, fix previews and mutation attempts', () => {
    fc.assert(fc.property(fc.array(cellArb, { maxLength: 60 }), (cells) => {
      const wb = new WorkbookModel({ fileName: 'p.xlsx', container: 'xlsx', sha256: 'abc', sheets: [{ name: 'S', cells }] });
      const before = snapshot(wb);
      const findings = runDetectors(wb);
      for (const f of findings) if (f.suggestedFix) previewFix(wb, f);
      new Overlay(wb, [{ sheet: 'S', cell: { row: 0, col: 0, value: 777 } }]);
      attemptMutations(wb);
      expect(snapshot(wb)).toBe(before);
      expect(wb.fileName).toBe('p.xlsx');
      expect(wb.sha256).toBe('abc');
    }), { numRuns: 150 });
  });

  it('exposes no Map, Set or mutable array', () => {
    const wb = workbook({ S: { A1: 1, A2: '=A1+1' } });
    const s = wb.sheets()[0];
    expect(Object.isFrozen(wb)).toBe(true);
    expect(Object.isFrozen(wb.sheets())).toBe(true);
    expect(Object.isFrozen(s.cellsInColumn(0))).toBe(true);
    expect(Object.isFrozen(s.getCell(1, 0))).toBe(true);
    expect(Object.isFrozen(s.getCell(1, 0)!.ast)).toBe(true);
    for (const v of Object.values(wb)) expect(v instanceof Map || v instanceof Set).toBe(false);
    for (const v of Object.values(s)) expect(v instanceof Map || v instanceof Set || Array.isArray(v)).toBe(false);
  });

  it('Overlay leaves the base untouched and exposes the change', () => {
    const wb = workbook({ S: { A1: 1, A2: 2 } });
    const ov = new Overlay(wb, [{ sheet: 'S', cell: { row: 0, col: 0, value: 5 } }]);
    expect(ov.sheet('S')!.getCell(0, 0)!.value).toBe(5);
    expect(wb.sheet('S')!.getCell(0, 0)!.value).toBe(1);
    expect(ov.sheet('S')!.cellsInColumn(0).map((c) => c.value)).toEqual([5, 2]);
  });
});

describe('Property 11: determinism', () => {
  it('two analyses give identical findings, order and IDs', () => {
    fc.assert(fc.property(fc.array(cellArb, { maxLength: 60 }), (cells) => {
      const make = () => new WorkbookModel({ fileName: 'd.xlsx', container: 'xlsx', sha256: '', sheets: [{ name: 'S', cells }] });
      expect(JSON.stringify(runDetectors(make()))).toBe(JSON.stringify(runDetectors(make())));
    }), { numRuns: 150 });
  });
});
