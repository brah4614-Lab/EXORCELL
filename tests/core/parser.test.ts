import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { parseFormula } from '../../src/core/parser/parser.ts';
import { formatFormula, shiftAst } from '../../src/core/parser/format.ts';
import { collectUnsupported, type Node } from '../../src/core/parser/ast.ts';
import { patternOf } from '../../src/core/r1c1.ts';

const ast = (f: string): Node => parseFormula(f).ast;
const fmt = (f: string): string => formatFormula(ast(f));

describe('parser', () => {
  it('respects precedence', () => {
    expect(fmt('1+2*3')).toBe('1+2*3');
    expect(ast('1+2*3')).toMatchObject({ type: 'binary', op: '+', right: { type: 'binary', op: '*' } });
    expect(ast('2^3^2')).toMatchObject({ type: 'binary', op: '^', left: { type: 'binary', op: '^' } });
    // Excel: unary minus binds tighter than ^ -> (-2)^2
    expect(ast('-2^2')).toMatchObject({ type: 'binary', op: '^', left: { type: 'unary', op: '-' } });
    expect(ast('1&2=3')).toMatchObject({ type: 'binary', op: '=', left: { type: 'binary', op: '&' } });
    expect(ast('50%')).toMatchObject({ type: 'percent' });
    expect(fmt('(1+2)*3')).toBe('(1+2)*3');
    expect(fmt('1-(2-3)')).toBe('1-(2-3)');
  });

  it('parses references, ranges and sheets', () => {
    expect(ast('$A$1')).toMatchObject({ type: 'ref', row: 0, col: 0, absRow: true, absCol: true });
    expect(ast('SUM(L30:L44)')).toMatchObject({ type: 'call', name: 'SUM', args: [{ type: 'range' }] });
    expect(ast('Sheet2!B3')).toMatchObject({ type: 'ref', sheet: 'Sheet2', row: 2, col: 1 });
    expect(ast("'My Sheet'!A1:A3")).toMatchObject({ type: 'range', sheet: 'My Sheet' });
    expect(fmt("'My Sheet'!A1:A3")).toBe("'My Sheet'!A1:A3");
    expect(ast('sum(a1:a2)')).toMatchObject({ type: 'call', name: 'SUM' });
  });

  it('parses literals and errors', () => {
    expect(ast('"a""b"')).toEqual({ type: 'str', value: 'a"b' });
    expect(ast('TRUE')).toEqual({ type: 'bool', value: true });
    expect(ast('#DIV/0!')).toEqual({ type: 'err', value: '#DIV/0!' });
    expect(ast('1.5E+3')).toEqual({ type: 'num', value: 1500 });
  });

  it('marks unknown functions and constructs as typed Unsupported nodes', () => {
    expect(ast('VLOOKUP(A1,B1:C9,2)')).toMatchObject({ type: 'unsupported', reason: 'function:VLOOKUP' });
    expect(ast('IF(A1,1,FOO())')).toMatchObject({ type: 'call', name: 'IF' });
    expect(collectUnsupported(ast('IF(A1,1,FOO())'))).toEqual(['function:FOO']);
    expect(ast('MyName*2')).toMatchObject({ left: { type: 'unsupported', reason: 'defined-name:MYNAME' } });
    expect(ast('SUM(A:A)')).toMatchObject({ args: [{ type: 'unsupported', reason: 'whole-column-reference' }] });
    expect(ast('[1]Sheet1!A1')).toMatchObject({ type: 'unsupported' });
    expect(ast('{1,2}')).toMatchObject({ type: 'unsupported', reason: 'array-constant' });
    expect(ast('1+')).toMatchObject({ type: 'unsupported' });
    expect(ast('SUM(1,2')).toMatchObject({ type: 'unsupported' });
  });

  it('applies formula limits to the cell only', () => {
    const long = parseFormula('1+'.repeat(4100) + '1');
    expect(long.limit).toBe('formula-too-long');
    const ok = parseFormula('1+'.repeat(4000) + '1');
    expect(ok.limit).toBeUndefined();
    expect(parseFormula('('.repeat(65) + '1' + ')'.repeat(65)).limit).toBe('formula-too-deep');
    expect(parseFormula('('.repeat(60) + '1' + ')'.repeat(60)).limit).toBeUndefined();
    expect(parseFormula('ABS('.repeat(70) + '1' + ')'.repeat(70)).limit).toBe('formula-too-deep');
  });
});

describe('r1c1 patterns', () => {
  it('shares a pattern between fill-copies only', () => {
    const p1 = patternOf(ast('A1+B1'), 0, 2);
    const p2 = patternOf(ast('A2+B2'), 1, 2);
    const p3 = patternOf(ast('A1+B2'), 1, 2);
    expect(p1).toBe(p2);
    expect(p3).not.toBe(p1);
    expect(patternOf(ast('$A$1*B1'), 0, 2)).toBe(patternOf(ast('$A$1*B5'), 4, 2));
    expect(patternOf(ast('sum( A1:A3 )'), 3, 0)).toBe(patternOf(ast('SUM(B1:B3)'), 3, 1));
  });

  // Property 2: pattern invariance under fill-copy.
  it('Property 2: pattern is invariant under fill-copy', () => {
    const refArb = fc.record({
      row: fc.integer({ min: 0, max: 200 }), col: fc.integer({ min: 0, max: 50 }),
      absRow: fc.boolean(), absCol: fc.boolean(),
    });
    const leaf: fc.Arbitrary<Node> = fc.oneof(
      refArb.map((r) => ({ type: 'ref', ...r }) as Node),
      fc.integer({ min: 0, max: 99 }).map((v) => ({ type: 'num', value: v }) as Node),
      fc.tuple(refArb, refArb).map(([s, e]) => ({ type: 'range', start: s, end: e }) as Node),
    );
    const tree = fc.letrec<{ node: Node }>((tie) => ({
      node: fc.oneof(
        { depthSize: 'small', withCrossShrink: true },
        leaf,
        fc.tuple(fc.constantFrom('+', '-', '*', '/', '&'), tie('node'), tie('node')).map(
          ([op, l, r]) => ({ type: 'binary', op, left: l, right: r }) as Node,
        ),
        fc.tuple(fc.constantFrom('SUM', 'MAX', 'ROUND'), fc.array(tie('node'), { minLength: 1, maxLength: 3 })).map(
          ([name, args]) => ({ type: 'call', name, args }) as Node,
        ),
      ),
    })).node;
    fc.assert(
      fc.property(
        tree, fc.integer({ min: 0, max: 300 }), fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 0, max: 300 }), fc.integer({ min: 0, max: 60 }),
        (node, hostRow, hostCol, dr, dc) => {
          const shifted = shiftAst(node, dr, dc);
          // Round-trip through text so the property also covers the parser.
          const reparsed = parseFormula(formatFormula(shifted)).ast;
          expect(patternOf(reparsed, hostRow + dr, hostCol + dc)).toBe(patternOf(node, hostRow, hostCol));
        },
      ),
    );
  });
});
