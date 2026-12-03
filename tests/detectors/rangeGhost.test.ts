import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { detectRangeGhost } from '../../src/detectors/rangeGhost.ts';
import { workbook, type Grid } from '../helpers.ts';

const col = (letter: string, from: number, values: number[]): Grid =>
  Object.fromEntries(values.map((v, i) => [`${letter}${from + i}`, v]));

describe('Range Ghost (unit)', () => {
  it('reports an AVERAGE that stops short, with HIGH confidence when a sibling covers its block', () => {
    const grid: Grid = {
      A1: 'Country', K1: 'g1', L1: 'g2',
      ...col('K', 2, [1, 2, 3, 4, 5, 6]),
      ...col('L', 2, [1, 2, 3, 4, 5, 6]),
      K9: { f: 'AVERAGE(K2:K7)', v: 3.5 },
      L9: { f: 'AVERAGE(L2:L5)', v: 2.5 },
    };
    const [f, ...rest] = detectRangeGhost(workbook({ S: grid }));
    expect(rest).toHaveLength(0);
    expect(f).toMatchObject({ anchor: 'L9', confidence: 'HIGH', kind: 'range-short' });
    expect(f.evidence).toMatchObject({ rangeUsed: 'L2:L5', suggestedRange: 'L2:L7', excludedCount: 2 });
    expect(f.suggestedFix).toEqual({ cell: 'L9', from: '=AVERAGE(L2:L5)', to: '=AVERAGE(L2:L7)' });
    expect(f.impact).toEqual({ cell: 'L9', before: '2.5', after: '3.5' });
  });

  it('is MEDIUM without a covering sibling', () => {
    const [f] = detectRangeGhost(workbook({ S: { ...col('A', 1, [1, 2, 3, 4]), A6: '=SUM(A1:A3)' } }));
    expect(f.confidence).toBe('MEDIUM');
  });

  it('handles missing cells at the start, horizontal ranges and $ markers', () => {
    const [f] = detectRangeGhost(workbook({ S: { A1: 1, B1: 2, C1: 3, D1: 4, F1: '=SUM($B$1:D1)' } }));
    expect(f.evidence).toMatchObject({ rangeUsed: '$B$1:D1', suggestedRange: '$A$1:D1' });
  });

  it('ignores headers, blanks and text (Requirement 4.5)', () => {
    expect(detectRangeGhost(workbook({ S: { A1: 'Head', ...col('A', 2, [1, 2, 3]), A5: 'x', A6: '=SUM(A2:A4)' } }))).toHaveLength(0);
  });

  it('a total row ends the block and is not excluded data (Requirement 4.6)', () => {
    const grid: Grid = { ...col('A', 1, [1, 2, 3]), A4: { f: 'SUM(A1:A3)', v: 6 }, A5: { f: 'SUM(A1:A3)', v: 6 } };
    expect(detectRangeGhost(workbook({ S: grid }))).toHaveLength(0);
  });

  it('numeric formulas count as data', () => {
    const grid: Grid = { A1: 1, A2: 2, A3: { f: 'A1+A2', v: 3 }, A5: '=SUM(A1:A2)' };
    const [f] = detectRangeGhost(workbook({ S: grid }));
    expect(f.evidence).toMatchObject({ suggestedRange: 'A1:A3' });
  });

  it('skips impact when involved formulas are unsupported', () => {
    const grid: Grid = { A1: 1, A2: 2, A3: { f: 'NOPE(1)', v: 3 }, A5: '=SUM(A1:A2)' };
    const [f] = detectRangeGhost(workbook({ S: grid }));
    expect(f.impact).toBeUndefined();
  });
});

const values = (n: number) => fc.array(fc.integer({ min: -1000, max: 1000 }), { minLength: n, maxLength: 40 });

describe('Range Ghost properties', () => {
  it('Property 3: no false alarm on full coverage', () => {
    fc.assert(fc.property(values(2), fc.constantFrom('SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'COUNTA'), (vs, fn) => {
      const grid: Grid = { B1: 'header', ...col('B', 2, vs), [`B${vs.length + 2}`]: 'end', D1: `=${fn}(B2:B${vs.length + 1})` };
      expect(detectRangeGhost(workbook({ S: grid }))).toHaveLength(0);
    }));
  });

  it('Property 4: a planted shortfall is found exactly once with the full block suggested', () => {
    fc.assert(fc.property(values(3), fc.integer({ min: 1, max: 5 }), fc.boolean(), (vs, kRaw, atEnd) => {
      const k = Math.min(kRaw, vs.length - 1);
      const n = vs.length;
      const [s, e] = atEnd ? [2, n + 1 - k] : [2 + k, n + 1];
      const grid: Grid = { B1: 'h', ...col('B', 2, vs), D5: `=SUM(B${s}:B${e})` };
      const fs = detectRangeGhost(workbook({ S: grid }));
      expect(fs).toHaveLength(1);
      expect(fs[0].evidence.suggestedRange).toBe(`B2:B${n + 1}`);
      expect(fs[0].evidence.excludedCount).toBe(k);
    }));
  });

  it('Property 5: total rows are not data; computed cells are', () => {
    fc.assert(fc.property(values(2), fc.nat({ max: 39 }), (vs, which) => {
      const n = vs.length;
      // Block followed by its own total: never reported as excluding the total.
      const g1: Grid = { ...col('C', 1, vs), [`C${n + 1}`]: { f: `SUM(C1:C${n})`, v: 0 } };
      expect(detectRangeGhost(workbook({ S: g1 }))).toHaveLength(0);
      // A numeric non-aggregate formula at one end of the block, omitted by the aggregate, is reported.
      const atStart = which % 2 === 0;
      const g2: Grid = { ...col('C', 2, vs), E1: `=SUM(C2:C${n + 1})` };
      if (atStart) g2.C1 = { f: 'C2*2', v: vs[0] * 2 };
      else g2[`C${n + 2}`] = { f: `C${n + 1}*2`, v: vs[n - 1] * 2 };
      const fs = detectRangeGhost(workbook({ S: g2 }));
      expect(fs).toHaveLength(1);
      expect(fs[0].evidence.excludedCount).toBe(1);
    }));
  });
});
