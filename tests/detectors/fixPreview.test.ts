import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { previewFix } from '../../src/detectors/fixPreview.ts';
import { runDetectors } from '../../src/detectors/index.ts';
import { workbook, type Grid } from '../helpers.ts';

describe('fix preview', () => {
  it('shows before/after for the fixed cell and its dependents, and resolves the finding', () => {
    const grid: Grid = {
      A1: 1, A2: 2, A3: 3, A4: 4,
      A6: { f: 'SUM(A1:A3)', v: 6 },
      B6: { f: 'A6*10', v: 60 },
    };
    const wb = workbook({ S: grid });
    const [f] = runDetectors(wb).filter((x) => x.detector === 'range-ghost');
    const p = previewFix(wb, f);
    expect(p.findingResolved).toBe(true);
    expect(p.changes).toEqual([
      { sheet: 'S', cell: 'A6', beforeFormula: '=SUM(A1:A3)', afterFormula: '=SUM(A1:A4)', before: '6', after: '10' },
      { sheet: 'S', cell: 'B6', beforeFormula: '=A6*10', afterFormula: '=A6*10', before: '60', after: '100' },
    ]);
  });

  it('fixes a hard-coded imposter by restoring the formula', () => {
    const grid: Grid = {};
    for (let r = 1; r <= 6; r++) { grid[`A${r}`] = r; grid[`B${r}`] = { f: `A${r}*2`, v: r * 2 }; }
    grid.B3 = 99;
    const wb = workbook({ S: grid });
    const f = runDetectors(wb).find((x) => x.anchor === 'B3')!;
    const p = previewFix(wb, f);
    expect(p.findingResolved).toBe(true);
    expect(p.changes[0]).toMatchObject({ cell: 'B3', before: '99', after: '6', afterFormula: '=A3*2' });
  });
});

describe('fix preview output cap', () => {
  it('clearly records when more than 200 affected cells are omitted from the preview', () => {
    const grid: Grid = { A1: 1, A2: 2, A3: 3, A6: { f: 'SUM(A1:A2)', v: 3 } };
    for (let i = 1; i <= 220; i++) grid[`B${i}`] = { f: 'A6+1', v: 4 };
    const wb = workbook({ S: grid });
    const finding = runDetectors(wb).find((f) => f.detector === 'range-ghost')!;
    const preview = previewFix(wb, finding);
    expect(preview.changes).toHaveLength(200);
    expect(preview.totalChanges).toBeGreaterThan(200);
    expect(preview.truncated).toBe(true);
  });
});

describe('Property 12: a fix removes its finding', () => {
  it('re-running the detector on the preview reports nothing at the anchor', () => {
    fc.assert(fc.property(
      fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 4, maxLength: 20 }),
      fc.integer({ min: 1, max: 3 }), fc.integer({ min: 4, max: 15 }), fc.nat(), fc.boolean(),
      (vals, cut, runLen, pick, hard) => {
        const n = vals.length;
        const grid: Grid = {};
        vals.forEach((v, i) => { grid[`A${i + 1}`] = v; });
        grid[`A${n + 2}`] = `=SUM(A1:A${Math.max(1, n - Math.min(cut, n - 2))})`;
        for (let r = 1; r <= runLen; r++) { grid[`D${r}`] = r; grid[`E${r}`] = { f: `D${r}+1`, v: r + 1 }; }
        const bad = 2 + (pick % (runLen - 2));
        grid[`E${bad}`] = hard ? 777 : { f: `D${bad}+2`, v: 0 };
        const wb = workbook({ S: grid });
        const fixable = runDetectors(wb).filter((f) => f.suggestedFix && f.detector !== 'truncation');
        expect(fixable.length).toBeGreaterThanOrEqual(2);
        for (const f of fixable) expect(previewFix(wb, f).findingResolved).toBe(true);
      },
    ), { numRuns: 150 });
  });
});
