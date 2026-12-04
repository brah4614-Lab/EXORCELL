import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { Evaluator } from '../../src/core/evaluator/evaluator.ts';
import { calibrate } from '../../src/core/evaluator/calibration.ts';
import { addr } from '../../src/core/a1.ts';
import { displayValue, isUnsupported, type Value } from '../../src/core/evaluator/values.ts';
import { workbook, type Grid } from '../helpers.ts';

/** Evaluates `formula` placed in Z1 of a sheet built from `grid` (all formulas recomputed). */
function evalIn(grid: Grid, formula: string): Value {
  const wb = workbook({ S: { ...grid, Z1: `=${formula}` } });
  return new Evaluator(wb, { cone: () => true }).cellValue('S', 0, 25);
}
const show = (v: Value) => displayValue(v);

describe('evaluator semantics (tech.md)', () => {
  it('arithmetic, coercion and precedence', () => {
    expect(evalIn({}, '1+2*3')).toBe(7);
    expect(evalIn({}, '-2^2')).toBe(4);
    expect(evalIn({}, '2^3^2')).toBe(64);
    expect(evalIn({}, '50%')).toBe(0.5);
    expect(evalIn({ A1: '3' }, 'A1*2')).toBe(6); // numeric text
    expect(show(evalIn({ A1: 'x' }, 'A1*2'))).toBe('#VALUE!');
    expect(evalIn({}, 'A1+1')).toBe(1); // blank is 0
    expect(evalIn({}, 'A1&"x"')).toBe('x'); // blank is ""
    expect(evalIn({ A1: true }, 'A1+1')).toBe(2);
    expect(show(evalIn({}, '1/0'))).toBe('#DIV/0!');
    expect(evalIn({}, '1&2')).toBe('12');
    expect(evalIn({}, '0.1+0.2&""')).toBe('0.3');
  });

  it('aggregates ignore text, booleans and blanks inside ranges', () => {
    const g: Grid = { A1: 1, A2: 'x', A3: true, A5: 4 };
    expect(evalIn(g, 'SUM(A1:A5)')).toBe(5);
    expect(evalIn(g, 'AVERAGE(A1:A5)')).toBe(2.5);
    expect(evalIn(g, 'MIN(A1:A5)')).toBe(1);
    expect(evalIn(g, 'MAX(A1:A5)')).toBe(4);
    expect(evalIn(g, 'COUNT(A1:A5)')).toBe(2);
    expect(evalIn(g, 'COUNTA(A1:A5)')).toBe(4);
    expect(show(evalIn({ A1: 'x' }, 'AVERAGE(A1:A2)'))).toBe('#DIV/0!');
    expect(show(evalIn({ A1: 1, A2: { error: '#N/A' } }, 'SUM(A1:A2)'))).toBe('#N/A');
    expect(evalIn({}, 'SUM(1,TRUE,"2")')).toBe(4); // literal arguments coerce
  });

  it('comparisons: numbers < text < booleans, case-insensitive text', () => {
    expect(evalIn({}, '1<"a"')).toBe(true);
    expect(evalIn({}, '"z"<TRUE')).toBe(true);
    expect(evalIn({}, '"abc"="ABC"')).toBe(true);
    expect(evalIn({}, 'A1=0')).toBe(true);
    expect(evalIn({}, 'A1=""')).toBe(true);
  });

  it('errors propagate leftmost first', () => {
    expect(show(evalIn({}, '#N/A+1/0'))).toBe('#N/A');
    expect(show(evalIn({}, '1/0+#N/A'))).toBe('#DIV/0!');
  });

  it('IF is lazy; IFERROR catches only Excel errors (Property 14 regressions)', () => {
    expect(evalIn({}, 'IF(TRUE,1,UNKNOWN())')).toBe(1);
    expect(evalIn({}, 'IF(FALSE,UNKNOWN(),2)')).toBe(2);
    expect(isUnsupported(evalIn({}, 'IF(TRUE,UNKNOWN(),2)'))).toBe(true);
    expect(isUnsupported(evalIn({}, 'IF(UNKNOWN(),1,2)'))).toBe(true);
    expect(evalIn({}, 'IF(FALSE,1)')).toBe(false);
    expect(show(evalIn({}, 'IF("x",1,2)'))).toBe('#VALUE!');
    expect(evalIn({}, 'IFERROR(1/0,7)')).toBe(7);
    expect(isUnsupported(evalIn({}, 'IFERROR(UNKNOWN(),7)'))).toBe(true);
    expect(evalIn({}, 'IF(1,1/0,2)')).toMatchObject({ code: '#DIV/0!' });
  });

  it('logical and math functions', () => {
    expect(evalIn({}, 'AND(TRUE,1)')).toBe(true);
    expect(evalIn({}, 'OR(FALSE,0)')).toBe(false);
    expect(evalIn({}, 'NOT(0)')).toBe(true);
    expect(evalIn({}, 'ABS(-3)')).toBe(3);
    expect(evalIn({}, 'ROUND(2.5,0)')).toBe(3);
    expect(show(evalIn({}, 'ROUND(1.7E+308,-308)'))).toBe('#NUM!');
    expect(show(evalIn({}, 'ROUND(1.7E+308,-308)+1'))).toBe('#NUM!'); // #NUM! propagates
  });

  it('unsupported propagates along dependencies and is never shown as a number', () => {
    const wb = workbook({ S: { A1: '=VLOOKUP(1,B1:C2,2)', A2: '=A1+1', A3: '=A2*2', A4: '=IF(TRUE,5,A3)' } });
    const ev = new Evaluator(wb, { cone: () => true });
    expect(isUnsupported(ev.cellValue('S', 2, 0))).toBe(true);
    expect(show(ev.cellValue('S', 2, 0))).toMatch(/^cannot evaluate: function:VLOOKUP/);
    expect(ev.cellValue('S', 3, 0)).toBe(5);
  });

  it('detects cycles', () => {
    const wb = workbook({ S: { A1: '=A2+1', A2: '=A1+1' } });
    expect(ev(wb, 'S', 0, 0)).toMatchObject({ kind: 'unsupported', reason: 'cycle' });
  });

  it('uses cached values outside the cone', () => {
    const wb = workbook({ S: { A1: 1, A2: { f: 'A1*100', v: 42 }, A3: '=A2+1' } });
    const onlyA3 = new Evaluator(wb, { cone: (_s, r) => r === 2 });
    expect(onlyA3.cellValue('S', 2, 0)).toBe(43);
    const all = new Evaluator(wb, { cone: () => true });
    expect(all.cellValue('S', 2, 0)).toBe(101);
  });

  it('canonicalises subnormal worksheet numbers to +0 and keeps -0', () => {
    const wb = workbook({ S: { A1: 5e-324, A2: -0 } });
    const e = new Evaluator(wb);
    expect(Object.is(e.cellValue('S', 0, 0), 0)).toBe(true);
    expect(Object.is(e.cellValue('S', 1, 0), -0)).toBe(true);
  });

  it('calibrates against cached values', () => {
    const wb = workbook({ S: { A1: 2, A2: 3, A3: { f: 'A1+A2', v: 5 }, A4: { f: 'A1*A2', v: 7 }, A5: { f: 'FOO(1)', v: 1 } } });
    const [cal] = calibrate(wb, addr);
    expect(cal).toMatchObject({ checked: 2, agreed: 1, unsupported: 1, rate: 0.5, lowConfidence: true });
  });

  it('uses the exact 99% threshold: 99% is not low-confidence; below 99% is', () => {
    const make = (agreedCount: number) => {
      const grid: Grid = { B1: 1 };
      for (let i = 0; i < 100; i++) grid[`A${i + 1}`] = { f: 'B1+1', v: i < agreedCount ? 2 : 3 };
      const [result] = calibrate(workbook({ S: grid }), addr);
      return result;
    };
    expect(make(99)).toMatchObject({ checked: 100, agreed: 99, rate: 0.99, lowConfidence: false });
    expect(make(98)).toMatchObject({ checked: 100, agreed: 98, rate: 0.98, lowConfidence: true });
  });
});

function ev(wb: ReturnType<typeof workbook>, s: string, r: number, c: number): Value {
  return new Evaluator(wb, { cone: () => true }).cellValue(s, r, c);
}

// Property 8: evaluator matches a direct TypeScript reference over the numeric subset.
describe('Property 8: evaluator equals a reference implementation', () => {
  type Expr = { f: string; v: number | 'ERR' };
  const ref = (v: number): number | 'ERR' => (Number.isFinite(v) ? (v !== 0 && Math.abs(v) < 2.22507385850721e-308 ? 0 : v) : 'ERR');
  const lift2 = (a: Expr, b: Expr, op: string, fn: (x: number, y: number) => number): Expr => ({
    f: `(${a.f}${op}${b.f})`,
    v: a.v === 'ERR' ? 'ERR' : b.v === 'ERR' ? 'ERR' : (op === '/' && b.v === 0 ? 'ERR' : ref(fn(a.v, b.v))),
  });
  const leaf: fc.Arbitrary<Expr> = fc.integer({ min: -50, max: 50 }).map((n) => ({ f: n < 0 ? `(${n})` : String(n), v: n }));
  const expr = fc.letrec<{ e: Expr }>((tie) => ({
    e: fc.oneof(
      { depthSize: 'small', withCrossShrink: true },
      leaf,
      fc.tuple(tie('e'), tie('e'), fc.constantFrom('+', '-', '*', '/')).map(([a, b, op]) =>
        lift2(a, b, op, op === '+' ? (x, y) => x + y : op === '-' ? (x, y) => x - y : op === '*' ? (x, y) => x * y : (x, y) => x / y)),
      fc.tuple(tie('e'), tie('e')).map(([a, b]) => ({
        f: `MAX(${a.f},${b.f})`, v: a.v === 'ERR' ? 'ERR' : b.v === 'ERR' ? 'ERR' : Math.max(a.v, b.v),
      })),
      fc.tuple(tie('e'), tie('e')).map(([a, b]) => ({
        f: `SUM(${a.f},${b.f})`, v: a.v === 'ERR' ? 'ERR' : b.v === 'ERR' ? 'ERR' : ref(a.v + b.v),
      })),
      tie('e').map((a) => ({ f: `ABS(${a.f})`, v: a.v === 'ERR' ? 'ERR' : Math.abs(a.v) })),
    ),
  })).e;
  it('matches on random expression trees', () => {
    fc.assert(fc.property(expr, (e) => {
      const got = evalIn({}, e.f);
      if (e.v === 'ERR') expect(typeof got === 'object' && got.kind === 'error').toBe(true);
      else expect(got).toBeCloseTo(e.v, 9);
    }), { numRuns: 500 });
  });
});

// Property 14: unsupported propagates only on evaluated paths.
describe('Property 14: Unsupported propagation', () => {
  it('chains reaching an unsupported node are Unsupported; untaken IF branches are not', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 12 }), fc.boolean(), (len, takeUnsupported) => {
      const grid: Grid = { A1: '=NOPE(1)' };
      for (let i = 2; i <= len; i++) grid[`A${i}`] = `=A${i - 1}+1`;
      const host = takeUnsupported ? `IF(TRUE,A${len},0)` : `IF(FALSE,A${len},9)`;
      const v = evalIn(grid, host);
      if (takeUnsupported) expect(isUnsupported(v)).toBe(true);
      else expect(v).toBe(9);
    }));
  });
});
