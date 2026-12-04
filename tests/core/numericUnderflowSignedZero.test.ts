import { describe, it, expect } from 'vitest';
import { Evaluator } from '../../src/core/evaluator/evaluator.ts';
import { toNumber } from '../../src/core/evaluator/values.ts';
import { excelRound } from '../../src/core/evaluator/round.ts';
import { formatFormula } from '../../src/core/parser/format.ts';
import { parseFormula } from '../../src/core/parser/parser.ts';
import { workbook } from '../helpers.ts';

const isPosZero = (value: unknown): boolean => Object.is(value, 0);
const isNegZero = (value: unknown): boolean => Object.is(value, -0);

function evaluate(formula: string): unknown {
  const wb = workbook({ S: { A1: formula } });
  const evaluator = new Evaluator(wb, { cone: () => true });
  return evaluator.cellValue('S', 0, 0);
}

describe('negative numeric-text underflow', () => {
  it('canonicalizes negative non-zero underflow to +0', () => {
    for (const text of ['-1e-400', '-1.0E-400', '-1e-320', '-5e-324']) {
      expect(isPosZero(toNumber(text)), text).toBe(true);
    }
  });

  it('preserves exact negative-zero text, including zero significands with exponents', () => {
    for (const text of ['-0', '-0.0', ' -000.000e-400 ']) {
      expect(isNegZero(toNumber(text)), text).toBe(true);
    }
  });

  it('keeps positive underflow canonicalized and ordinary finite text unchanged', () => {
    expect(isPosZero(toNumber('1e-400'))).toBe(true);
    expect(isPosZero(toNumber('1e-320'))).toBe(true);
    expect(toNumber('-0.125')).toBe(-0.125);
  });
});

describe('signed underflowing formula literals', () => {
  it('canonicalizes negative subnormal and underflowing literals to +0', () => {
    for (const formula of [
      '=-1E-320',
      '=-1E-400',
      '=ROUND(-1E-320,330)',
      '=ROUND(-1E-400,330)',
      '=--1E-320',
      '=-1E-320%',
      '=-(1E-320)',
      '=ROUND(--1E-320,330)',
      '=-"1e-400"',
      '=-"1E-320"',
      '=--"1e-400"',
      '=ROUND(-"1E-320",330)',
    ]) {
      expect(isPosZero(evaluate(formula)), formula).toBe(true);
    }
  });

  it('preserves exact negative zero and negative normal values', () => {
    for (const formula of ['=-0', '=-0.0e-400']) {
      expect(isNegZero(evaluate(formula)), formula).toBe(true);
    }
    expect(isNegZero(evaluate('=ROUND(-0.1,0)'))).toBe(true);
    expect(evaluate('=-0.125')).toBe(-0.125);
  });

  it('keeps the original underflowing numeric lexeme when formatting the AST', () => {
    expect(formatFormula(parseFormula('-1E-400').ast)).toBe('-1E-400');
    expect(formatFormula(parseFormula('-1E-320').ast)).toBe('-1E-320');
  });

  it('direct ROUND input underflow still becomes +0', () => {
    expect(isPosZero(excelRound(-1e-320, 330))).toBe(true);
    expect(isPosZero(excelRound(-5e-324, 324))).toBe(true);
  });
});

describe('computed negative subnormal results', () => {
  it('canonicalizes a non-zero negative subnormal computed result to +0', () => {
    const wb = workbook({ S: { A1: -1e-200, A2: 1e-120, B1: '=A1*A2' } });
    const evaluator = new Evaluator(wb, { cone: () => true });
    expect(isPosZero(evaluator.cellValue('S', 0, 1))).toBe(true);
  });
});
