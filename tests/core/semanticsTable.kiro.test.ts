// K1: rule-by-rule conformance of the evaluator to ".kiro/steering/tech.md",
// section "Evaluator semantics (supported subset)" (and requirements.md Requirement 14).
// Expected values are derived from that text only, not from implementation output.
// Low-level ROUND numeric boundaries are covered by tests/core/round.test.ts and its oracle;
// this file checks only the evaluator integration of ROUND.
import { describe, it, expect } from 'vitest';
import { Evaluator } from '../../src/core/evaluator/evaluator.ts';
import { displayValue, isUnsupported, type Value } from '../../src/core/evaluator/values.ts';
import { workbook, type Grid } from '../helpers.ts';

/** Evaluates `formula` placed in Z1 of sheet "S" (built from `grid`), recomputing every formula. */
function ev(grid: Grid, formula: string, extra: Record<string, Grid> = {}): Value {
  const wb = workbook({ S: { ...grid, Z1: `=${formula}` }, ...extra });
  return new Evaluator(wb, { cone: () => true }).cellValue('S', 0, 25);
}
const err = (grid: Grid, formula: string, extra: Record<string, Grid> = {}) => displayValue(ev(grid, formula, extra));

describe('Literals', () => {
  it('number literal', () => expect(ev({}, '42')).toBe(42));
  it('decimal number literal', () => expect(ev({}, '1.5')).toBe(1.5));
  it('string literal', () => expect(ev({}, '"abc"')).toBe('abc'));
  it('boolean literals', () => {
    expect(ev({}, 'TRUE')).toBe(true);
    expect(ev({}, 'FALSE')).toBe(false);
  });
});

describe('References', () => {
  it('A1 reference', () => expect(ev({ A1: 7 }, 'A1')).toBe(7));
  it('absolute $A$1 reference', () => expect(ev({ A1: 7 }, '$A$1')).toBe(7));
  it('mixed $A1 and A$1 references', () => {
    expect(ev({ A1: 7 }, '$A1')).toBe(7);
    expect(ev({ A1: 7 }, 'A$1')).toBe(7);
  });
  it('range reference inside an aggregate', () => expect(ev({ A1: 1, A2: 2, B1: 3, B2: 4 }, 'SUM(A1:B2)')).toBe(10));
  it('same-workbook sheet reference Sheet2!A1', () => {
    expect(ev({}, 'Sheet2!A1', { Sheet2: { A1: 9 } })).toBe(9);
  });
  it('sheet-qualified range Sheet2!A1:A2', () => {
    expect(ev({}, 'SUM(Sheet2!A1:A2)', { Sheet2: { A1: 4, A2: 5 } })).toBe(9);
  });
});

describe('Operators', () => {
  it('+', () => expect(ev({}, '2+3')).toBe(5));
  it('- (binary)', () => expect(ev({}, '2-3')).toBe(-1));
  it('*', () => expect(ev({}, '2*3')).toBe(6));
  it('/', () => expect(ev({}, '6/3')).toBe(2));
  it('/ by zero is #DIV/0!', () => expect(err({}, '1/0')).toBe('#DIV/0!'));
  it('^', () => expect(ev({}, '2^3')).toBe(8));
  it('& concatenates text', () => expect(ev({}, '"a"&"b"')).toBe('ab'));
  it('& converts numbers to text', () => expect(ev({}, '1&2')).toBe('12'));
  it('unary minus', () => {
    expect(ev({ A1: 5 }, '-A1')).toBe(-5);
    expect(ev({}, '-(3)')).toBe(-3);
  });
  it('% postfix divides by 100', () => expect(ev({}, '50%')).toBe(0.5));
  it('comparison =', () => {
    expect(ev({}, '1=1')).toBe(true);
    expect(ev({}, '1=2')).toBe(false);
  });
  it('comparison <>', () => {
    expect(ev({}, '1<>2')).toBe(true);
    expect(ev({}, '1<>1')).toBe(false);
  });
  it('comparison <', () => {
    expect(ev({}, '1<2')).toBe(true);
    expect(ev({}, '2<2')).toBe(false);
  });
  it('comparison >', () => {
    expect(ev({}, '3>2')).toBe(true);
    expect(ev({}, '2>2')).toBe(false);
  });
  it('comparison <=', () => {
    expect(ev({}, '2<=2')).toBe(true);
    expect(ev({}, '3<=2')).toBe(false);
  });
  it('comparison >=', () => {
    expect(ev({}, '2>=2')).toBe(true);
    expect(ev({}, '1>=2')).toBe(false);
  });
});

describe('Blank cells', () => {
  it('blank is 0 in arithmetic (each operator side)', () => {
    expect(ev({}, 'A1+1')).toBe(1);
    expect(ev({ A1: 5 }, 'A1+B1')).toBe(5);
    expect(ev({}, 'A1*5')).toBe(0);
    expect(ev({ A1: 5 }, 'A1-B1')).toBe(5);
  });
  it('blank is "" in &', () => {
    expect(ev({}, 'A1&"x"')).toBe('x');
    expect(ev({}, '"x"&A1')).toBe('x');
  });
  const g: Grid = { A1: 1, A3: 5 }; // A2 and A4 blank
  it('SUM ignores blanks inside a range', () => expect(ev(g, 'SUM(A1:A4)')).toBe(6));
  it('AVERAGE ignores blanks inside a range (divides by 2, not 4)', () => expect(ev(g, 'AVERAGE(A1:A4)')).toBe(3));
  it('MIN ignores blanks inside a range (blank is not 0)', () => expect(ev(g, 'MIN(A1:A4)')).toBe(1));
  it('MAX ignores blanks inside a range (blank is not 0)', () => expect(ev({ A1: -1, A3: -5 }, 'MAX(A1:A4)')).toBe(-1));
  it('COUNT ignores blanks inside a range', () => expect(ev(g, 'COUNT(A1:A4)')).toBe(2));
  it('COUNTA ignores blanks inside a range', () => expect(ev(g, 'COUNTA(A1:A4)')).toBe(2));
});

describe('Text', () => {
  it('numeric text converts to a number in arithmetic', () => {
    expect(ev({ A1: '3' }, 'A1*2')).toBe(6);
    expect(ev({}, '"3"+1')).toBe(4);
  });
  it('other text in arithmetic gives #VALUE!', () => {
    expect(err({ A1: 'x' }, 'A1*2')).toBe('#VALUE!');
    expect(err({}, '"abc"+1')).toBe('#VALUE!');
  });
  const g: Grid = { A1: 1, A2: 'x', A3: 'y', A4: 4 };
  it('SUM ignores text inside a range', () => expect(ev(g, 'SUM(A1:A4)')).toBe(5));
  it('AVERAGE ignores text inside a range', () => expect(ev(g, 'AVERAGE(A1:A4)')).toBe(2.5));
  it('MIN ignores text inside a range', () => expect(ev({ A1: 'x', A2: 3, A3: 4 }, 'MIN(A1:A3)')).toBe(3));
  it('MAX ignores text inside a range', () => expect(ev({ A1: 'x', A2: 3, A3: 4 }, 'MAX(A1:A3)')).toBe(4));
  it('COUNT ignores text inside a range', () => expect(ev(g, 'COUNT(A1:A4)')).toBe(2));
  it('COUNTA counts text inside a range', () => expect(ev(g, 'COUNTA(A1:A4)')).toBe(4));
});

describe('Booleans', () => {
  it('TRUE = 1 and FALSE = 0 in direct arithmetic', () => {
    expect(ev({}, 'TRUE+1')).toBe(2);
    expect(ev({}, 'FALSE+1')).toBe(1);
    expect(ev({ A1: true }, 'A1+1')).toBe(2);
    expect(ev({ A1: false }, 'A1+1')).toBe(1);
  });
  const g: Grid = { A1: 1, A2: true, A3: false, A4: 4 };
  it('SUM ignores booleans inside a range', () => expect(ev(g, 'SUM(A1:A4)')).toBe(5));
  it('AVERAGE ignores booleans inside a range', () => expect(ev(g, 'AVERAGE(A1:A4)')).toBe(2.5));
  it('MIN ignores booleans inside a range (FALSE is not 0)', () => expect(ev({ A1: false, A2: 3, A3: 4 }, 'MIN(A1:A3)')).toBe(3));
  it('MAX ignores booleans inside a range (TRUE is not 1)', () => expect(ev({ A1: true, A2: -3, A3: -4 }, 'MAX(A1:A3)')).toBe(-3));
  it('COUNT ignores booleans inside a range', () => expect(ev(g, 'COUNT(A1:A4)')).toBe(2));
  it('COUNTA counts booleans inside a range', () => expect(ev(g, 'COUNTA(A1:A4)')).toBe(4));
});

describe('Comparison ordering', () => {
  it('numbers < text when types differ', () => {
    expect(ev({}, '1<"a"')).toBe(true);
    expect(ev({}, '999999<"a"')).toBe(true);
    expect(ev({}, '"a"<1')).toBe(false);
  });
  it('text < booleans when types differ', () => {
    expect(ev({}, '"z"<TRUE')).toBe(true);
    expect(ev({}, 'TRUE<"z"')).toBe(false);
  });
  it('numbers < booleans (transitive across the three types)', () => {
    expect(ev({}, '999999<FALSE')).toBe(true);
  });
  it('text comparison is case-insensitive', () => {
    expect(ev({}, '"abc"="ABC"')).toBe(true);
    expect(ev({}, '"a"<"B"')).toBe(true);
    expect(ev({}, '"B"<"a"')).toBe(false);
    expect(ev({}, '"abc"<>"ABC"')).toBe(false);
  });
  it('blank compares as 0 against numbers', () => {
    expect(ev({}, 'A1=0')).toBe(true);
    expect(ev({}, 'A1<1')).toBe(true);
    expect(ev({}, 'A1>-1')).toBe(true);
    expect(ev({}, 'A1=1')).toBe(false);
  });
  it('blank compares as "" against text', () => {
    expect(ev({}, 'A1=""')).toBe(true);
    expect(ev({}, 'A1<"a"')).toBe(true);
    expect(ev({}, 'A1="a"')).toBe(false);
  });
});

describe('Errors', () => {
  it('errors in operands propagate, leftmost first', () => {
    expect(err({}, '#N/A+1/0')).toBe('#N/A');
    expect(err({}, '1/0+#N/A')).toBe('#DIV/0!');
  });
  it('an error cell propagates through arithmetic', () => {
    expect(err({ A1: { error: '#REF!' } }, 'A1+1')).toBe('#REF!');
  });
  it('leftmost error wins across a range in an aggregate', () => {
    expect(err({ A1: 1, A2: { error: '#N/A' }, A3: { error: '#DIV/0!' } }, 'SUM(A1:A3)')).toBe('#N/A');
  });
  it('leftmost error wins across function arguments', () => {
    expect(err({}, 'SUM(#N/A,1/0)')).toBe('#N/A');
    expect(err({}, 'SUM(1/0,#N/A)')).toBe('#DIV/0!');
  });
  it('AVERAGE with no numeric values gives #DIV/0! (empty range)', () => expect(err({}, 'AVERAGE(A1:A3)')).toBe('#DIV/0!'));
  it('AVERAGE with no numeric values gives #DIV/0! (text and booleans only)', () => {
    expect(err({ A1: 'x', A2: true }, 'AVERAGE(A1:A2)')).toBe('#DIV/0!');
  });
});

describe('SUM / AVERAGE / MIN / MAX / COUNT / COUNTA: numeric basics', () => {
  const g: Grid = { A1: 2, A2: 4, A3: 9 };
  it('SUM', () => expect(ev(g, 'SUM(A1:A3)')).toBe(15));
  it('AVERAGE', () => expect(ev(g, 'AVERAGE(A1:A3)')).toBe(5));
  it('MIN', () => expect(ev(g, 'MIN(A1:A3)')).toBe(2));
  it('MAX', () => expect(ev(g, 'MAX(A1:A3)')).toBe(9));
  it('COUNT', () => expect(ev(g, 'COUNT(A1:A3)')).toBe(3));
  it('COUNTA', () => expect(ev(g, 'COUNTA(A1:A3)')).toBe(3));
  it('accept scalar arguments and mixed ranges/scalars', () => {
    expect(ev(g, 'SUM(A1:A3,1)')).toBe(16);
    expect(ev({}, 'MAX(1,5,3)')).toBe(5);
    expect(ev({}, 'MIN(4,2,3)')).toBe(2);
  });
});

describe('IF', () => {
  it('chooses a when the condition is TRUE', () => expect(ev({}, 'IF(TRUE,1,2)')).toBe(1));
  it('chooses b when the condition is FALSE', () => expect(ev({}, 'IF(FALSE,1,2)')).toBe(2));
  it('non-zero number is TRUE', () => {
    expect(ev({}, 'IF(5,1,2)')).toBe(1);
    expect(ev({}, 'IF(-0.5,1,2)')).toBe(1);
  });
  it('zero is FALSE', () => expect(ev({}, 'IF(0,1,2)')).toBe(2));
  it('missing b gives FALSE when the condition is FALSE', () => expect(ev({}, 'IF(FALSE,1)')).toBe(false));
  it('missing b is not used when the condition is TRUE', () => expect(ev({}, 'IF(TRUE,1)')).toBe(1));
  it('text condition gives #VALUE!', () => expect(err({}, 'IF("x",1,2)')).toBe('#VALUE!'));
  it('an error in cond is returned as is', () => {
    expect(err({}, 'IF(1/0,1,2)')).toBe('#DIV/0!');
    expect(err({ A1: { error: '#N/A' } }, 'IF(A1,1,2)')).toBe('#N/A');
  });
  it('an Unsupported cond is returned as Unsupported', () => {
    expect(isUnsupported(ev({}, 'IF(NOPE(),1,2)'))).toBe(true);
  });
  it('cond is evaluated first: an error in cond wins over an error in a branch', () => {
    expect(err({}, 'IF(#N/A,1/0,1/0)')).toBe('#N/A');
  });
  it('lazy: an erroring unselected b branch is ignored', () => expect(ev({}, 'IF(TRUE,1,1/0)')).toBe(1));
  it('lazy: an erroring unselected a branch is ignored', () => expect(ev({}, 'IF(FALSE,1/0,2)')).toBe(2));
  it('lazy: an Unsupported unselected b branch is ignored', () => expect(ev({}, 'IF(TRUE,1,NOPE())')).toBe(1));
  it('lazy: an Unsupported unselected a branch is ignored', () => expect(ev({}, 'IF(FALSE,NOPE(),2)')).toBe(2));
  it('lazy: an Unsupported cell in the unselected branch is ignored', () => {
    expect(ev({ A1: '=NOPE()' }, 'IF(TRUE,1,A1)')).toBe(1);
  });
  it('an Unsupported selected branch propagates', () => {
    expect(isUnsupported(ev({}, 'IF(TRUE,NOPE(),2)'))).toBe(true);
    expect(isUnsupported(ev({}, 'IF(FALSE,1,NOPE())'))).toBe(true);
  });
  it('an erroring selected branch returns the error', () => {
    expect(err({}, 'IF(TRUE,1/0,2)')).toBe('#DIV/0!');
  });
});

describe('IFERROR', () => {
  const codes = ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!'] as const;
  for (const code of codes) {
    it(`returns alt when v is ${code} (error cell)`, () => {
      expect(ev({ A1: { error: code } }, 'IFERROR(A1,"alt")')).toBe('alt');
    });
  }
  it('returns alt for a computed #DIV/0!', () => expect(ev({}, 'IFERROR(1/0,7)')).toBe(7));
  it('returns alt for a computed #VALUE!', () => expect(ev({}, 'IFERROR("x"+1,7)')).toBe(7));
  it('returns alt for a computed #NUM!', () => expect(ev({}, 'IFERROR(ROUND(1.7E+308,-308),7)')).toBe(7));
  it('returns v unchanged when v is not an error', () => {
    expect(ev({}, 'IFERROR(5,7)')).toBe(5);
    expect(ev({}, 'IFERROR("t",7)')).toBe('t');
    expect(ev({}, 'IFERROR(FALSE,7)')).toBe(false);
  });
  it('Unsupported is not an Excel error: it propagates instead of invoking alt', () => {
    expect(isUnsupported(ev({}, 'IFERROR(NOPE(),7)'))).toBe(true);
  });
  it('Unsupported through a dependency also propagates past IFERROR', () => {
    expect(isUnsupported(ev({ A1: '=NOPE()', A2: '=A1+1' }, 'IFERROR(A2,7)'))).toBe(true);
  });
});

describe('ROUND (evaluator integration)', () => {
  it('rounds half away from zero (positive)', () => expect(ev({}, 'ROUND(2.5,0)')).toBe(3));
  it('rounds half away from zero (negative)', () => expect(ev({}, 'ROUND(-2.5,0)')).toBe(-3));
  it('positive num_digits', () => expect(ev({}, 'ROUND(2.675,2)')).toBe(2.68));
  it('negative num_digits rounds to tens', () => expect(ev({}, 'ROUND(-1234.5,-1)')).toBe(-1230));
  it('negative num_digits rounds to hundreds', () => expect(ev({}, 'ROUND(1234.5,-2)')).toBe(1200));
  it('non-integer num_digits is truncated toward zero (1.9 -> 1)', () => expect(ev({}, 'ROUND(2.55,1.9)')).toBe(2.6));
  it('non-integer num_digits is truncated toward zero (-0.9 -> 0)', () => expect(ev({}, 'ROUND(-2.5,-0.9)')).toBe(-3));
  it('non-numeric num_digits gives #VALUE!', () => {
    expect(err({}, 'ROUND(2.5,"x")')).toBe('#VALUE!');
    expect(err({ A1: 'x' }, 'ROUND(2.5,A1)')).toBe('#VALUE!');
  });
  it('results outside the finite range give #NUM!', () => expect(err({}, 'ROUND(1.7E+308,-308)')).toBe('#NUM!'));
  it('reads x from a cell reference', () => expect(ev({ A1: 1.005 }, 'ROUND(A1,2)')).toBe(1.01));
});

describe('ABS', () => {
  it('negative becomes positive', () => expect(ev({}, 'ABS(-3)')).toBe(3));
  it('positive unchanged', () => expect(ev({}, 'ABS(3)')).toBe(3));
  it('blank is 0', () => expect(ev({}, 'ABS(A1)')).toBe(0));
  it('numeric text converts', () => expect(ev({}, 'ABS("-3")')).toBe(3));
  it('other text gives #VALUE!', () => expect(err({}, 'ABS("x")')).toBe('#VALUE!'));
  it('propagates errors', () => expect(err({}, 'ABS(1/0)')).toBe('#DIV/0!'));
});

describe('AND / OR / NOT', () => {
  it('AND is TRUE only when all arguments are true', () => {
    expect(ev({}, 'AND(TRUE,TRUE)')).toBe(true);
    expect(ev({}, 'AND(TRUE,FALSE)')).toBe(false);
  });
  it('AND treats non-zero numbers as TRUE and 0 as FALSE', () => {
    expect(ev({}, 'AND(TRUE,1)')).toBe(true);
    expect(ev({}, 'AND(TRUE,0)')).toBe(false);
  });
  it('OR is TRUE when any argument is true', () => {
    expect(ev({}, 'OR(FALSE,TRUE)')).toBe(true);
    expect(ev({}, 'OR(FALSE,FALSE)')).toBe(false);
  });
  it('OR treats 0 as FALSE and non-zero as TRUE', () => {
    expect(ev({}, 'OR(FALSE,0)')).toBe(false);
    expect(ev({}, 'OR(FALSE,2)')).toBe(true);
  });
  it('NOT negates booleans', () => {
    expect(ev({}, 'NOT(TRUE)')).toBe(false);
    expect(ev({}, 'NOT(FALSE)')).toBe(true);
  });
  it('NOT treats 0 as FALSE and non-zero as TRUE', () => {
    expect(ev({}, 'NOT(0)')).toBe(true);
    expect(ev({}, 'NOT(5)')).toBe(false);
  });
  it('errors propagate through AND / OR / NOT', () => {
    expect(err({}, 'AND(TRUE,1/0)')).toBe('#DIV/0!');
    expect(err({}, 'OR(1/0,TRUE)')).toBe('#DIV/0!');
    expect(err({}, 'NOT(1/0)')).toBe('#DIV/0!');
  });
});

describe('Unsupported (never guessed)', () => {
  it('an unknown function is Unsupported, not a number', () => {
    const v = ev({}, 'NOPE(1)');
    expect(isUnsupported(v)).toBe(true);
    expect(displayValue(v)).toMatch(/^cannot evaluate/);
  });
  it('Unsupported propagates through arithmetic and aggregates on the evaluated path', () => {
    expect(isUnsupported(ev({ A1: '=NOPE()' }, 'A1+1'))).toBe(true);
    expect(isUnsupported(ev({ A1: '=NOPE()', A2: 1 }, 'SUM(A1:A2)'))).toBe(true);
  });
});
