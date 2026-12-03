import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { detectImposterCell } from '../../src/detectors/imposterCell.ts';
import { workbook, type Grid } from '../helpers.ts';

/** Column C = A*B for rows 1..n; optional overrides. */
function run(n: number, overrides: Grid = {}): Grid {
  const g: Grid = {};
  for (let r = 1; r <= n; r++) {
    g[`A${r}`] = r;
    g[`B${r}`] = 2;
    g[`C${r}`] = { f: `A${r}*B${r}`, v: r * 2 };
  }
  return { ...g, ...overrides };
}

describe('Imposter Cell (unit)', () => {
  it('flags an inconsistent formula with the expected formula', () => {
    const fs = detectImposterCell(workbook({ S: run(8, { C4: { f: 'A4*B5', v: 8 } }) }));
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ anchor: 'C4', kind: 'inconsistent', confidence: 'HIGH' });
    expect(fs[0].evidence).toMatchObject({ expectedFormula: '=A4*B4', actual: '=A4*B5' });
    expect(fs[0].suggestedFix).toEqual({ cell: 'C4', from: '=A4*B5', to: '=A4*B4' });
  });

  it('flags a hard-coded number inside a run', () => {
    const fs = detectImposterCell(workbook({ S: run(5, { C3: 6 }) }));
    expect(fs).toHaveLength(1);
    expect(fs[0]).toMatchObject({ anchor: 'C3', kind: 'hardcoded', confidence: 'MEDIUM' });
  });

  it('ignores headers, totals directly below the run, and uniform runs', () => {
    expect(detectImposterCell(workbook({ S: run(6, { C7: { f: 'SUM(C1:C6)', v: 42 } }) }))).toHaveLength(0);
    const withHeader: Grid = { C1: 'Total' };
    for (let r = 2; r <= 6; r++) { withHeader[`A${r}`] = r; withHeader[`C${r}`] = { f: `A${r}*2`, v: r * 2 }; }
    expect(detectImposterCell(workbook({ S: withHeader }))).toHaveLength(0);
  });

  it('does not report constants among sparse formulas (Requirement 5.6)', () => {
    const g: Grid = { A1: { f: 'B1*2', v: 0 }, A2: 5, A3: 6, A4: 7, A5: { f: 'B5*2', v: 0 } };
    expect(detectImposterCell(workbook({ S: g }))).toHaveLength(0);
  });

  it('reports a cell flagged by both scans once (column wins)', () => {
    const g: Grid = { Z1: 3 };
    for (let r = 1; r <= 5; r++) for (const L of 'ABCDE') g[`${L}${r}`] = { f: '$Z$1*2', v: 6 };
    g.C3 = 99;
    const fs = detectImposterCell(workbook({ S: g }));
    expect(fs.filter((f) => f.anchor === 'C3')).toHaveLength(1);
    expect(fs.find((f) => f.anchor === 'C3')!.evidence.scan).toBe('column');
  });
});

describe('Imposter Cell properties', () => {
  it('Property 6: exactly the deviant is reported; none without a deviant', () => {
    fc.assert(fc.property(fc.integer({ min: 4, max: 30 }), fc.nat(), fc.boolean(), fc.boolean(), (m, pick, asConstant, plant) => {
      const i = 2 + (pick % (m - 2)); // interior row 2..m-1
      const g = run(m, plant ? { [`C${i}`]: asConstant ? 12345 : { f: `A${i}+B${i}`, v: 0 } } : {});
      const fs = detectImposterCell(workbook({ S: g }));
      if (!plant) expect(fs).toHaveLength(0);
      else expect(fs.map((f) => f.anchor)).toEqual([`C${i}`]);
    }));
  });

  it('Property 6b: sparse formulas raise no imposters', () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: -99, max: 99 }), { minLength: 3, maxLength: 30 }), fc.nat(), (vals, seed) => {
      const n = vals.length;
      const g: Grid = {};
      // Fewer than 2/3 formulas: put formulas at a minority of positions (at most floor((2n-1)/3)).
      const maxF = Math.max(0, Math.ceil((2 * n) / 3) - 1);
      const fCount = maxF === 0 ? 0 : seed % (maxF + 1);
      vals.forEach((v, idx) => {
        const r = idx + 1;
        g[`E${r}`] = idx < fCount ? { f: `F${r}*2`, v } : v;
      });
      expect(detectImposterCell(workbook({ S: g }))).toHaveLength(0);
    }));
  });
});
