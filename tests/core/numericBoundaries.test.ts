// Numeric boundaries: overflow to Infinity, ±MAX_VALUE, underflow / subnormals, and invalid
// (non-finite) inputs. Valid values must pass through unchanged — nothing is clamped.
import { describe, it, expect } from 'vitest';
import { excelRound } from '../../src/core/evaluator/round.ts';
import { Evaluator } from '../../src/core/evaluator/evaluator.ts';
import { fromCell, num, toNumber } from '../../src/core/evaluator/values.ts';
import { canonicalNumber, makeCell, MIN_WORKSHEET_NORMAL } from '../../src/core/model.ts';
import { parseFormula } from '../../src/core/parser/parser.ts';
import { importWorkbook, type SheetJsLike } from '../../src/io/importWorkbook.ts';
import { ParseFailure } from '../../src/io/limits.ts';
import { buildZip, minimalXlsxEntries } from '../io/zipBuilder.ts';
import { workbook } from '../helpers.ts';

const MAX = Number.MAX_VALUE;
const MIN_NORMAL_F64 = 2.2250738585072014e-308; // smallest positive normal binary64
const NUM = { kind: 'error', code: '#NUM!' };
const VALUE = { kind: 'error', code: '#VALUE!' };

describe('worksheet numeric domain (canonicalNumber)', () => {
  it('keeps valid finite values unchanged, including both extremes and signed zero', () => {
    for (const x of [MAX, -MAX, 1e308, -1e308, 1, -1, 0.1, MIN_WORKSHEET_NORMAL, -MIN_WORKSHEET_NORMAL, 1e-300]) {
      expect(Object.is(canonicalNumber(x), x)).toBe(true);
    }
    expect(Object.is(canonicalNumber(-0), -0)).toBe(true);
    expect(Object.is(canonicalNumber(0), 0)).toBe(true);
  });

  it('maps magnitudes below the worksheet minimum (subnormals) to +0', () => {
    for (const x of [Number.MIN_VALUE, -Number.MIN_VALUE, 1e-320, -1e-320, MIN_NORMAL_F64 / 2]) {
      expect(Object.is(canonicalNumber(x), 0)).toBe(true);
    }
  });

  it('documents the worksheet minimum: binary64 normals below it are still +0', () => {
    // Excel writes the minimum as 2.22507385850721E-308 (15 digits), slightly above the
    // binary64 minimum normal, so the binary64 minimum itself is outside the worksheet domain.
    expect(MIN_NORMAL_F64 < MIN_WORKSHEET_NORMAL).toBe(true);
    expect(Object.is(canonicalNumber(MIN_NORMAL_F64), 0)).toBe(true);
  });
});

describe('model invariant: cells never hold non-finite numbers', () => {
  it('throws instead of clamping or replacing NaN / ±Infinity', () => {
    for (const v of [NaN, Infinity, -Infinity]) {
      expect(() => makeCell({ row: 0, col: 0, value: v })).toThrow(RangeError);
    }
  });

  it('stores ±MAX_VALUE exactly', () => {
    expect(makeCell({ row: 0, col: 0, value: MAX }).value).toBe(MAX);
    expect(makeCell({ row: 0, col: 0, value: -MAX }).value).toBe(-MAX);
  });
});

describe('evaluator value conversions', () => {
  it('num(): finite results pass through, overflow becomes #NUM!', () => {
    expect(num(MAX)).toBe(MAX);
    expect(num(-MAX)).toBe(-MAX);
    expect(num(MAX + MAX)).toEqual(NUM);
    expect(num(-MAX - MAX)).toEqual(NUM);
    expect(num(NaN)).toEqual(NUM);
    expect(Object.is(num(-0), -0)).toBe(true);
    expect(Object.is(num(-5e-324), 0)).toBe(true);
  });

  it('fromCell(): a non-finite stored value is #NUM!, never a number', () => {
    expect(fromCell(NaN)).toEqual(NUM);
    expect(fromCell(Infinity)).toEqual(NUM);
    expect(fromCell(-Infinity)).toEqual(NUM);
    expect(fromCell(MAX)).toBe(MAX);
  });

  it('toNumber(): numeric text beyond the binary64 range is #VALUE!, not Infinity', () => {
    expect(toNumber('1e400')).toEqual(VALUE);
    expect(toNumber('-1E+309')).toEqual(VALUE);
    expect(toNumber('1.7976931348623157e308')).toBe(MAX);
    expect(toNumber('Infinity')).toEqual(VALUE);
    expect(toNumber('NaN')).toEqual(VALUE);
    expect(Object.is(toNumber('1e-400'), 0)).toBe(true); // underflow to +0, like any subnormal
  });
});

describe('formula literals', () => {
  it('a numeric literal beyond the binary64 range is unsupported, not evaluated', () => {
    expect(parseFormula('1E+400').ast).toMatchObject({ type: 'unsupported' });
    expect(parseFormula('A1*1E+309').ast).toMatchObject({ type: 'unsupported' });
    expect(parseFormula('1.7976931348623157E+308').ast).toEqual({ type: 'num', value: MAX });
  });
});

describe('arithmetic and aggregates at the boundary (full recompute)', () => {
  const wb = workbook({
    S: {
      A1: MAX, A2: MAX, A3: 1e200, A4: -MAX, A5: '1e400', A6: 5e-324, A7: 1e-200,
      B1: '=A1+A2', B2: '=A3*A3', B3: '=SUM(A1:A2)', B4: '=AVERAGE(A1:A2)', B5: '=A1-A4',
      B6: '=A1^2', B7: '=A1/1e-300', B8: '=A5+0', B9: '=SUM(A1,A4)', B10: '=MAX(A1,A4)',
      B11: '=A1*1', B12: '=A6', B13: '=A7*A7', B14: '=-A7*A7', B15: '=ROUND(A1,-308)', B16: '=ROUND(A1,2)',
    },
  });
  const ev = new Evaluator(wb, { cone: () => true });
  const at = (row: number) => ev.cellValue('S', row - 1, 1);

  it('overflow to Infinity yields #NUM!', () => {
    for (const r of [1, 2, 3, 4, 5, 6, 7, 15]) expect(at(r), `B${r}`).toEqual(NUM);
  });

  it('valid boundary values are unchanged', () => {
    expect(at(9)).toBe(0);
    expect(at(10)).toBe(MAX);
    expect(at(11)).toBe(MAX);
    expect(at(16)).toBe(MAX);
  });

  it('underflow yields zero (stored subnormal and computed underflow)', () => {
    expect(Object.is(at(12), 0)).toBe(true);
    expect(Object.is(at(13), 0)).toBe(true);
    // -1e-200 * 1e-200 underflows past the subnormals to an IEEE -0; the documented domain
    // rule preserves an exact -0 (only non-zero subnormals become +0), so it compares equal to 0.
    expect(Object.is(at(14), -0)).toBe(true);
    expect(at(14) === 0).toBe(true);
  });

  it('out-of-range numeric text in arithmetic is #VALUE!', () => {
    expect(at(8)).toEqual(VALUE);
  });
});

describe('ROUND invalid inputs', () => {
  it('rejects every non-finite argument with #VALUE!', () => {
    for (const [x, n] of [[NaN, 0], [Infinity, 0], [-Infinity, 2], [1, Infinity], [1, -Infinity], [1, NaN]] as const) {
      expect(excelRound(x, n)).toBe('#VALUE!');
    }
  });

  it('returns #NUM! (never Infinity, never x) when the rounded value overflows', () => {
    expect(excelRound(MAX, -308)).toBe('#NUM!');
    expect(excelRound(-MAX, -308)).toBe('#NUM!');
    expect(excelRound(MAX, 0)).toBe(MAX); // large-integer guard: unchanged
    expect(excelRound(-MAX, 5)).toBe(-MAX);
  });
});

describe('import: non-finite SheetJS values are rejected, never coerced', () => {
  const sheetjs = (cell: Record<string, unknown>): SheetJsLike => ({
    read: () => ({ SheetNames: ['S'], Sheets: { S: { '!data': [[{ t: 'n', v: 1 }, cell]] } } }),
  });

  for (const [label, cell] of [
    ['NaN', { t: 'n', v: NaN }],
    ['Infinity', { t: 'n', v: Infinity }],
    ['-Infinity', { t: 'n', v: -Infinity }],
    ['invalid date', { t: 'd', v: new Date(NaN) }],
  ] as const) {
    it(`rejects ${label} with ParseFailure`, async () => {
      await expect(importWorkbook('a.xlsx', buildZip(minimalXlsxEntries()), sheetjs(cell), { trustedInAppReplica: true })).rejects.toBeInstanceOf(ParseFailure);
    });
  }

  it('accepts ±MAX_VALUE unchanged', async () => {
    const xl: SheetJsLike = { read: () => ({ SheetNames: ['S'], Sheets: { S: { '!data': [[{ t: 'n', v: MAX }, { t: 'n', v: -MAX }]] } } }) };
    const { model } = await importWorkbook('a.xlsx', buildZip(minimalXlsxEntries()), xl, { trustedInAppReplica: true });
    expect(model.sheet('S')!.getCell(0, 0)!.value).toBe(MAX);
    expect(model.sheet('S')!.getCell(0, 1)!.value).toBe(-MAX);
  });
});
