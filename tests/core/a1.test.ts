import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
  parseA1, formatA1, colToLetters, lettersToCol, parseRange, formatRange, addr, MAX_ROWS_XLSX, MAX_COLS_XLSX,
} from '../../src/core/a1.ts';

describe('a1', () => {
  it('converts columns', () => {
    expect(colToLetters(0)).toBe('A');
    expect(colToLetters(25)).toBe('Z');
    expect(colToLetters(26)).toBe('AA');
    expect(colToLetters(701)).toBe('ZZ');
    expect(colToLetters(702)).toBe('AAA');
    expect(colToLetters(16383)).toBe('XFD');
    expect(lettersToCol('XFD')).toBe(16383);
    expect(lettersToCol('XFE')).toBe(-1);
    expect(lettersToCol('a')).toBe(0);
  });

  it('parses absolute markers', () => {
    expect(parseA1('$B$7')).toEqual({ row: 6, col: 1, absRow: true, absCol: true });
    expect(parseA1('B$7')).toEqual({ row: 6, col: 1, absRow: true, absCol: false });
    expect(parseA1('$B7')).toEqual({ row: 6, col: 1, absRow: false, absCol: true });
    expect(parseA1('A0')).toBeNull();
    expect(parseA1('A01')).toBeNull();
    expect(parseA1('A1048577')).toBeNull();
    expect(parseA1('SUM')).toBeNull();
  });

  it('parses and formats ranges', () => {
    const r = parseRange('$L$30:L44');
    expect(r).not.toBeNull();
    expect(formatRange(r!)).toBe('$L$30:L44');
    expect(addr(29, 11)).toBe('L30');
  });

  // Property 1: A1 round trip.
  it('Property 1: parseA1(formatA1(x)) === x', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: MAX_ROWS_XLSX - 1 }),
        fc.integer({ min: 0, max: MAX_COLS_XLSX - 1 }),
        fc.boolean(),
        fc.boolean(),
        (row, col, absRow, absCol) => {
          const x = { row, col, absRow, absCol };
          expect(parseA1(formatA1(x))).toEqual(x);
        },
      ),
      { numRuns: 1000 },
    );
  });
});
