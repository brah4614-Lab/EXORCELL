import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { excelRound } from '../../src/core/evaluator/round.ts';
import { oracleRound } from './roundOracle.ts';

const same = (a: unknown, b: unknown): boolean => (typeof a === 'number' && typeof b === 'number' ? Object.is(a, b) : a === b);

describe('ROUND required cases (tech.md)', () => {
  const cases: [number, number, number | string][] = [
    [2.675, 2, 2.68], [1.005, 2, 1.01], [-0.125, 2, -0.13], [0.285, 2, 0.29], [1234.5, -2, 1200],
    [-1234.5, -1, -1230], [999.5, 0, 1000], [5e-10, 9, 1e-9], [2.5, 1.9, 2.5], [-2.5, -0.9, -3], [123, -20, 0],
    [1e300, 5, 1e300], [1.7976931348623157e308, 2, 1.7976931348623157e308], [1e308, 16, 1e308],
    [5e-324, 2, 0], [1e-20, 16, 0], [1e300, -16, 1e300], [1e-300, -1, 0],
    [2.5, 0, 3], [-2.5, 0, -3],
    [1234567890123445, -1, 1234567890123450], [1000000000000005, -1, 1000000000000010],
    [1.2345678901234567e-300, 309, 1.23456789e-300], [1.7e308, -308, '#NUM!'],
    [1e-320, 330, 0], [1e-320, 324, 0], [1.7976931348623157e308, -1, '#NUM!'], [-1.7976931348623157e308, -2, '#NUM!'], [5e-324, 324, 0], [-1e-320, 330, 0], [2.22507385850721e-308, 308, 0],
  ];
  for (const [x, n, want] of cases) {
    it(`ROUND(${x},${n}) = ${String(want)}`, () => {
      const got = excelRound(x, n);
      if (typeof want === 'number') expect(got).toBeCloseTo(want, 15);
      expect(same(got, want) || (typeof got === 'number' && typeof want === 'number' && got === want)).toBe(true);
      expect(same(oracleRound(x, n), got)).toBe(true);
    });
  }

  it('preserves and produces signed zero exactly', () => {
    expect(Object.is(excelRound(-0, 2), -0)).toBe(true);
    expect(Object.is(excelRound(0, 2), 0)).toBe(true);
    expect(Object.is(excelRound(-0.1, 0), -0)).toBe(true);
    expect(Object.is(excelRound(0.1, 0), 0)).toBe(true);
    expect(Object.is(excelRound(-5e-324, 2), 0)).toBe(true); // subnormal input canonicalises to +0
    expect(Object.is(excelRound(-1e-320, 330), 0)).toBe(true);
  });

  it('rejects non-finite inputs with #VALUE!', () => {
    expect(excelRound(NaN, 1)).toBe('#VALUE!');
    expect(excelRound(Infinity, 1)).toBe('#VALUE!');
    expect(excelRound(1, NaN)).toBe('#VALUE!');
  });
});

// Property 17 (ROUND part): production equals the independent oracle.
describe('Property 17: ROUND matches the independent BigInt oracle', () => {
  const check = (x: number, n: number) => {
    const got = excelRound(x, n);
    const want = oracleRound(x, n);
    if (!same(got, want)) throw new Error(`ROUND(${x},${n}) = ${String(got)}, oracle ${String(want)}`);
    // Safety invariant: never NaN/Infinity, never a subnormal.
    if (typeof got === 'number') {
      expect(Number.isFinite(got)).toBe(true);
      expect(got === 0 || Math.abs(got) >= 2.22507385850721e-308).toBe(true);
    }
  };

  it('core domain |x| < 1e15, n in [-15, 15]', () => {
    fc.assert(fc.property(
      fc.double({ min: -1e15, max: 1e15, noNaN: true, noDefaultInfinity: true }),
      fc.integer({ min: -15, max: 15 }), check), { numRuns: 3000 });
  });

  it('all finite doubles, n in [-400, 400]', () => {
    fc.assert(fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), fc.integer({ min: -400, max: 400 }), check),
      { numRuns: 3000 });
  });

  it('focused exponent boundaries', () => {
    const n = fc.oneof(
      fc.integer({ min: -340, max: -300 }), fc.integer({ min: -20, max: -15 }),
      fc.integer({ min: -1, max: 1 }), fc.integer({ min: 299, max: 340 }),
    );
    const x = fc.oneof(
      fc.double({ min: 1e-310, max: 1e-300, noNaN: true }),
      fc.double({ min: 1e300, max: 1.7976931348623157e308, noNaN: true }),
      fc.double({ min: 2.2e-308, max: 2.3e-308, noNaN: true }),
      fc.double({ min: -1e-300, max: -1e-310, noNaN: true }),
      fc.constantFrom(Number.MIN_VALUE, 1e-320, -1e-320, 2.22507385850721e-308, 1.7e308, -1.7e308),
    );
    fc.assert(fc.property(x, n, check), { numRuns: 3000 });
  });

  it('exact integer halfway cases around 15 significant digits', () => {
    fc.assert(fc.property(fc.integer({ min: 100_000_000_000_000, max: 999_999_999_999_999 }), fc.integer({ min: -3, max: -1 }),
      (m, n) => check(m * 10 + 5, n)), { numRuns: 2000 });
  });
});
