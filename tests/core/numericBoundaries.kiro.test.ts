// K4 review: sign handling at the worksheet numeric boundary (exact IEEE -0 versus non-zero
// underflow). Complements tests/core/numericBoundaries.test.ts without repeating it.
//
// Owner-approved rules (K4 decisions D-03 / D-04):
//   A. Any non-zero worksheet value with 0 < |x| < 2.22507385850721E-308 becomes +0, whatever
//      its original sign (imported values, numeric text, formula literals, computed results,
//      non-zero decimal ROUND results that convert to zero or a subnormal).
//   B. Exact IEEE -0 is preserved where the result is exactly negative zero (the value -0,
//      the text "-0", ROUND(-0.1,0), an arithmetic result that is exactly -0).
// Every sign-sensitive assertion uses Object.is.
//
// `it.fails` marks a documented MISMATCH between the implementation and these rules. It passes
// while the production code is wrong and starts failing when it is fixed, which is the signal
// to turn it into a plain `it`. Production code is deliberately not changed in K4.
import { describe, it, expect } from 'vitest';
import { Evaluator } from '../../src/core/evaluator/evaluator.ts';
import { excelRound } from '../../src/core/evaluator/round.ts';
import { toNumber } from '../../src/core/evaluator/values.ts';
import { makeCell } from '../../src/core/model.ts';
import { importWorkbook, type SheetJsLike } from '../../src/io/importWorkbook.ts';
import { buildZip, minimalXlsxEntries } from '../io/zipBuilder.ts';
import { workbook } from '../helpers.ts';

const isPosZero = (x: unknown): boolean => Object.is(x, 0);
const isNegZero = (x: unknown): boolean => Object.is(x, -0);

describe('K4: stored values (rule A for non-zero subnormals, rule B for exact -0)', () => {
  it('makeCell: a negative non-zero subnormal becomes +0; an exact -0 stays -0', () => {
    for (const v of [-5e-324, -1e-320, -2.2250738585072014e-308]) {
      expect(isPosZero(makeCell({ row: 0, col: 0, value: v }).value), String(v)).toBe(true);
    }
    expect(isNegZero(makeCell({ row: 0, col: 0, value: -0 }).value)).toBe(true);
  });

  it('import: negative subnormals become +0 and exact -0 is preserved end to end', async () => {
    const xl: SheetJsLike = {
      read: () => ({ SheetNames: ['S'], Sheets: { S: { '!data': [[{ t: 'n', v: -5e-324 }, { t: 'n', v: -0 }, { t: 'n', v: -1e-320 }]] } } }),
    };
    const { model } = await importWorkbook('a.xlsx', buildZip(minimalXlsxEntries()), xl);
    const s = model.sheet('S')!;
    expect(isPosZero(s.getCell(0, 0)!.value)).toBe(true);
    expect(isNegZero(s.getCell(0, 1)!.value)).toBe(true);
    expect(isPosZero(s.getCell(0, 2)!.value)).toBe(true);
  });
});

describe('K4: numeric text coercion (D-03)', () => {
  it('exact text "-0" preserves negative zero (rule B)', () => {
    expect(isNegZero(toNumber('-0'))).toBe(true);
    expect(isNegZero(toNumber(' -0.0 '))).toBe(true);
  });

  it('negative text that is a non-zero subnormal becomes +0 (rule A)', () => {
    expect(isPosZero(toNumber('-1e-320'))).toBe(true);
    expect(isPosZero(toNumber('-5e-324'))).toBe(true);
  });

  it('positive text that underflows past every subnormal is +0 (rule A)', () => {
    expect(isPosZero(toNumber('1e-400'))).toBe(true);
  });

  // MISMATCH 1: Number('-1e-400') is the IEEE -0 and canonicalNumber() keeps an exact -0, so
  // toNumber('-1e-400') returns -0. The text names a NON-ZERO value, so rule A requires +0.
  it.fails('MISMATCH 1: negative non-zero text underflow "-1e-400" is +0; currently -0', () => {
    expect(isPosZero(toNumber('-1e-400'))).toBe(true);
  });
});

describe('K4: ROUND signed zero, separated by cause', () => {
  it('direct excelRound(-1e-320, 330): the subnormal argument is canonicalised to +0 before rounding', () => {
    expect(isPosZero(excelRound(-1e-320, 330))).toBe(true);
    expect(isPosZero(excelRound(-5e-324, 324))).toBe(true);
  });

  it('a negative NORMAL input whose rounding coefficient is exactly zero returns -0 (rule B)', () => {
    expect(isNegZero(excelRound(-0.1, 0))).toBe(true);
    expect(isNegZero(excelRound(-0, 2))).toBe(true);
  });
});

describe('K4: formula-level sign handling', () => {
  const wb = workbook({
    S: {
      A1: -1e-200, A2: 1e-120, A3: -0, A4: -5e-324,
      B1: '=A1*A2', // exact product -1e-320: a non-zero negative subnormal -> +0 (rule A)
      B2: '=A3', // reference to a stored exact -0 (rule B)
      B3: '=-1E-320', // negative non-zero subnormal literal (rule A)
      B4: '=1E-400', // positive literal that underflows (rule A)
      B5: '=-1E-400', // negative non-zero underflowing literal (rule A)
      B6: '=A4', // stored negative subnormal read back (rule A)
      B7: '=A3*1', // exact -0 times positive stays exactly -0 (rule B)
      B8: '=ROUND(-1E-320,330)', // required tech.md case written as a worksheet formula
      B9: '=ROUND(-0.1,0)', // exact-zero coefficient from a negative normal input (rule B)
    },
  });
  const ev = new Evaluator(wb, { cone: () => true });
  const at = (row: number) => ev.cellValue('S', row - 1, 1);

  it('a computed negative non-zero subnormal result is +0 (rule A)', () => {
    expect(isPosZero(at(1))).toBe(true);
  });

  it('exact -0 is preserved through a reference and through multiplication (rule B)', () => {
    expect(isNegZero(at(2))).toBe(true);
    expect(isNegZero(at(7))).toBe(true);
  });

  it('a positive underflowing literal and a stored negative subnormal are +0 (rule A)', () => {
    expect(isPosZero(at(4))).toBe(true);
    expect(isPosZero(at(6))).toBe(true);
  });

  it('ROUND(-0.1,0) as a formula is -0 (rule B)', () => {
    expect(isNegZero(at(9))).toBe(true);
  });

  // MISMATCH 2: the literal 1E-320 is canonicalised to +0, the unary minus then yields an exact
  // -0, and ROUND preserves it, so the formula gives -0 although the argument represents a
  // non-zero negative subnormal that rule A requires to be +0 before ROUND evaluates.
  it.fails('MISMATCH 2: =ROUND(-1E-320,330) is +0; currently -0', () => {
    expect(isPosZero(at(8))).toBe(true);
  });

  // MISMATCH 3 (found while aligning with rule A; the same cause as MISMATCH 2): a negated
  // subnormal or underflowing literal is -(+0) = -0, but rule A names "negative subnormal
  // formula literals" and requires +0.
  it.fails('MISMATCH 3: the negative literals =-1E-320 and =-1E-400 are +0; currently -0', () => {
    expect(isPosZero(at(3))).toBe(true);
    expect(isPosZero(at(5))).toBe(true);
  });
});
