// Precedence-climbing formula parser.
// Excel precedence (high -> low): ':' range, unary +/-, '%', '^', '* /', '+ -', '&', comparisons.
// Formulas over the length/depth limits are reported via `limit`, so the caller can
// mark only that cell unsupported. Parse failures become an Unsupported root node.
import { parseA1, lettersToCol } from '../a1.ts';
import { SUPPORTED_FUNCTIONS, type BinaryOp, type Node, type RefPart } from './ast.ts';
import { tokenize, type Token } from './tokenizer.ts';

export const MAX_FORMULA_LENGTH = 8192;
export const MAX_FORMULA_DEPTH = 64;

export type FormulaLimit = 'formula-too-long' | 'formula-too-deep';

export interface ParseResult {
  readonly ast: Node;
  readonly limit?: FormulaLimit;
}

const BINARY_PREC: Record<string, number> = {
  '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1,
  '&': 2,
  '+': 3, '-': 3,
  '*': 4, '/': 4,
  '^': 5,
};

class ParseFail extends Error {
  readonly reason: string;
  constructor(reason: string) { super(reason); this.reason = reason; }
}
class DepthFail extends Error {}

class Parser {
  private pos = 0;
  private depth = 0;
  private readonly toks: Token[];
  constructor(toks: Token[]) { this.toks = toks; }

  private peek(): Token | undefined { return this.toks[this.pos]; }
  private next(): Token | undefined { return this.toks[this.pos++]; }
  private enter(): void { if (++this.depth > MAX_FORMULA_DEPTH) throw new DepthFail(); }
  private leave(): void { this.depth--; }

  parseFormula(): Node {
    const node = this.expr(1);
    if (this.pos < this.toks.length) throw new ParseFail('unexpected-token');
    return node;
  }

  private expr(minPrec: number): Node {
    let left = this.unary();
    for (;;) {
      const tok = this.peek();
      if (!tok || tok.t !== 'op' || tok.v === '%') break;
      const prec = BINARY_PREC[tok.v];
      if (prec === undefined || prec < minPrec) break;
      this.next();
      this.enter();
      const right = this.expr(prec + 1); // all binary operators are left-associative in Excel
      this.leave();
      left = { type: 'binary', op: tok.v as BinaryOp, left, right };
    }
    return left;
  }

  private unary(): Node {
    const tok = this.peek();
    if (tok && tok.t === 'op' && (tok.v === '-' || tok.v === '+')) {
      this.next();
      this.enter();
      const arg = this.unary();
      this.leave();
      return { type: 'unary', op: tok.v, arg };
    }
    let node = this.primary();
    while (this.peek()?.t === 'op' && (this.peek() as { v: string }).v === '%') {
      this.next();
      node = { type: 'percent', arg: node };
    }
    return node;
  }

  private primary(): Node {
    const tok = this.next();
    if (!tok) throw new ParseFail('unexpected-end');
    switch (tok.t) {
      case 'num': return this.rowRangeCheck(tok.v, tok.raw);
      case 'str': return { type: 'str', value: tok.v };
      case 'err': return { type: 'err', value: tok.v };
      case 'bad': throw new ParseFail(tok.v);
      case '(': {
        this.enter();
        const inner = this.expr(1);
        this.leave();
        if (this.next()?.t !== ')') throw new ParseFail('missing-close-paren');
        return inner;
      }
      case '{': {
        let level = 1;
        while (level > 0) {
          const t = this.next();
          if (!t) throw new ParseFail('unterminated-array');
          if (t.t === '{') level++;
          if (t.t === '}') level--;
        }
        return { type: 'unsupported', reason: 'array-constant' };
      }
      case 'word': return this.word(tok);
      default: throw new ParseFail('unexpected-token');
    }
  }

  private rowRangeCheck(value: number, raw?: string): Node {
    if (this.peek()?.t === ':') throw new ParseFail('whole-row-reference');
    return raw === undefined ? { type: 'num', value } : { type: 'num', value, raw };
  }

  private word(tok: { v: string; sheet?: string }): Node {
    const upper = tok.v.toUpperCase();
    if (this.peek()?.t === '(' && tok.sheet === undefined) return this.call(upper);
    const ref = parseA1(tok.v);
    if (ref) {
      if (this.peek()?.t === ':') {
        this.next();
        const second = this.next();
        if (!second || second.t !== 'word') throw new ParseFail('bad-range');
        const end = parseA1(second.v);
        if (!end) throw new ParseFail('bad-range');
        if (second.sheet !== undefined && second.sheet !== tok.sheet) {
          return { type: 'unsupported', reason: '3d-or-cross-sheet-range' };
        }
        return { type: 'range', sheet: tok.sheet, start: ref, end };
      }
      return { type: 'ref', sheet: tok.sheet, ...ref };
    }
    if (tok.sheet === undefined && (upper === 'TRUE' || upper === 'FALSE')) {
      return { type: 'bool', value: upper === 'TRUE' };
    }
    if (this.peek()?.t === ':') {
      this.next();
      const second = this.next();
      if (!second || second.t !== 'word') throw new ParseFail('bad-range');
      if (lettersToCol(tok.v.replace(/\$/g, '')) >= 0 && lettersToCol(second.v.replace(/\$/g, '')) >= 0) {
        return { type: 'unsupported', reason: 'whole-column-reference' };
      }
      return { type: 'unsupported', reason: '3d-reference' };
    }
    return { type: 'unsupported', reason: `defined-name:${upper}` };
  }

  private call(rawName: string): Node {
    this.next(); // '('
    this.enter();
    const args: Node[] = [];
    if (this.peek()?.t !== ')') {
      for (;;) {
        // Excel allows empty arguments: IF(A1,,1)
        const p = this.peek();
        if (p && (p.t === ',' || p.t === ')')) args.push({ type: 'unsupported', reason: 'empty-argument' });
        else args.push(this.expr(1));
        const sep = this.next();
        if (!sep) throw new ParseFail('missing-close-paren');
        if (sep.t === ')') break;
        if (sep.t !== ',') throw new ParseFail('bad-argument-list');
      }
    } else {
      this.next();
    }
    this.leave();
    const name = rawName;
    if (name === 'TRUE' && args.length === 0) return { type: 'bool', value: true };
    if (name === 'FALSE' && args.length === 0) return { type: 'bool', value: false };
    if (SUPPORTED_FUNCTIONS.has(name)) return { type: 'call', name, args };
    return { type: 'unsupported', reason: `function:${name}`, args };
  }
}

/** Parses formula text (without the leading '='). Never throws. */
export function parseFormula(text: string): ParseResult {
  if (text.length > MAX_FORMULA_LENGTH) {
    return { ast: { type: 'unsupported', reason: 'formula-too-long' }, limit: 'formula-too-long' };
  }
  const src = text.startsWith('=') ? text.slice(1) : text;
  try {
    return { ast: new Parser(tokenize(src)).parseFormula() };
  } catch (e) {
    if (e instanceof DepthFail) {
      return { ast: { type: 'unsupported', reason: 'formula-too-deep' }, limit: 'formula-too-deep' };
    }
    if (e instanceof ParseFail) return { ast: { type: 'unsupported', reason: `parse-error:${e.reason}` } };
    throw e;
  }
}

export type { RefPart };
