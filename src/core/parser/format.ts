// AST -> A1 formula text, and AST shifting for fill-copy (used for expected formulas
// and suggested fixes). Relative references shift; absolute parts stay fixed.
import { colToLetters, quoteSheetName } from '../a1.ts';
import type { Node, RefPart } from './ast.ts';

const PREC: Record<string, number> = {
  '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5,
};

function refText(r: RefPart): string {
  return `${r.absCol ? '$' : ''}${colToLetters(r.col)}${r.absRow ? '$' : ''}${r.row + 1}`;
}

function numText(n: number): string {
  return String(n).toUpperCase().replace('E+', 'E+');
}

/** Formats an AST as A1 formula text (without '='). Unsupported nodes render as reason markers. */
export function formatFormula(node: Node): string {
  switch (node.type) {
    case 'num': return node.raw ?? numText(node.value);
    case 'str': return `"${node.value.replace(/"/g, '""')}"`;
    case 'bool': return node.value ? 'TRUE' : 'FALSE';
    case 'err': return node.value;
    case 'ref': return `${node.sheet !== undefined ? quoteSheetName(node.sheet) + '!' : ''}${refText(node)}`;
    case 'range':
      return `${node.sheet !== undefined ? quoteSheetName(node.sheet) + '!' : ''}${refText(node.start)}:${refText(node.end)}`;
    case 'unary': return `${node.op}${wrap(node.arg, 6)}`;
    case 'percent': return `${wrap(node.arg, 7)}%`;
    case 'binary': {
      const p = PREC[node.op];
      return `${wrap(node.left, p)}${node.op}${wrap(node.right, p + 1)}`;
    }
    case 'call': return `${node.name}(${node.args.map(formatFormula).join(',')})`;
    case 'unsupported': {
      if (node.reason.startsWith('function:')) {
        return `${node.reason.slice(9)}(${(node.args ?? []).map(formatFormula).join(',')})`;
      }
      if (node.reason === 'empty-argument') return '';
      return `«${node.reason}»`;
    }
  }
}

function precOf(node: Node): number {
  if (node.type === 'binary') return PREC[node.op];
  if (node.type === 'unary') return 6;
  if (node.type === 'percent') return 7;
  return 8;
}

function wrap(node: Node, minPrec: number): string {
  const s = formatFormula(node);
  return precOf(node) < minPrec ? `(${s})` : s;
}

function shiftPart(p: RefPart, dr: number, dc: number): RefPart | null {
  const row = p.absRow ? p.row : p.row + dr;
  const col = p.absCol ? p.col : p.col + dc;
  if (row < 0 || col < 0) return null;
  return { row, col, absRow: p.absRow, absCol: p.absCol };
}

/** Shifts relative references by (dr, dc), as Excel fill-copy does. Off-sheet refs become #REF!. */
export function shiftAst(node: Node, dr: number, dc: number): Node {
  switch (node.type) {
    case 'ref': {
      const p = shiftPart(node, dr, dc);
      return p ? { type: 'ref', sheet: node.sheet, ...p } : { type: 'err', value: '#REF!' };
    }
    case 'range': {
      const s = shiftPart(node.start, dr, dc);
      const e = shiftPart(node.end, dr, dc);
      return s && e ? { type: 'range', sheet: node.sheet, start: s, end: e } : { type: 'err', value: '#REF!' };
    }
    case 'unary': return { type: 'unary', op: node.op, arg: shiftAst(node.arg, dr, dc) };
    case 'percent': return { type: 'percent', arg: shiftAst(node.arg, dr, dc) };
    case 'binary':
      return { type: 'binary', op: node.op, left: shiftAst(node.left, dr, dc), right: shiftAst(node.right, dr, dc) };
    case 'call': return { type: 'call', name: node.name, args: node.args.map((a) => shiftAst(a, dr, dc)) };
    case 'unsupported':
      return node.args ? { ...node, args: node.args.map((a) => shiftAst(a, dr, dc)) } : node;
    default: return node;
  }
}
