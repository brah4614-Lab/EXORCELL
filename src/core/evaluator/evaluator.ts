// AST interpreter for the supported subset. It recomputes only formula cells inside the
// requested cone (memoized, with cycle detection); every other cell uses the value cached
// in the file. Unsupported is a value that propagates only along evaluated paths.
import { rangeBounds } from '../a1.ts';
import { hasNonZeroDecimalSignificand, MIN_WORKSHEET_NORMAL } from '../numericDomain.ts';
import type { CellModel, SheetView, WorkbookView } from '../model.ts';
import type { Node } from '../parser/ast.ts';
import { callFunction, compare, type Arg } from './functions.ts';
import {
  err, fromCell, isAbrupt, isError, num, toBool, toNumber, toText, unsupported, type Value,
} from './values.ts';

export type ConePredicate = (sheet: string, row: number, col: number) => boolean;

export interface EvaluatorOptions {
  /** Formula cells for which the formula is recomputed. Default: none (cached values only). */
  readonly cone?: ConePredicate;
  /** Replacement ASTs for specific cells, keyed by cellKey(sheet,row,col). */
  readonly overrides?: ReadonlyMap<string, Node>;
}

export const cellKey = (sheet: string, row: number, col: number): string => `${sheet}\u0000${row}\u0000${col}`;

const MAX_RANGE_CELLS = 5_000_000;

/**
 * True when a unary/percent-only expression wraps a non-zero numeric literal that was
 * already below the worksheet minimum. Its sign belongs to that literal and must be
 * applied before the worksheet boundary canonicalizes the non-zero value to +0.
 */
function isUnderflowingNumericLiteral(node: Node): boolean {
  if (node.type === 'unary' || node.type === 'percent') return isUnderflowingNumericLiteral(node.arg);
  if (node.type === 'num') return node.raw !== undefined;
  if (node.type === 'str') {
    const raw = node.value.trim();
    if (!hasNonZeroDecimalSignificand(raw)) return false;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && (parsed === 0 || Math.abs(parsed) < MIN_WORKSHEET_NORMAL);
  }
  return false;
}

export class Evaluator {
  readonly #wb: WorkbookView;
  readonly #cone: ConePredicate;
  readonly #overrides: ReadonlyMap<string, Node>;
  readonly #memo = new Map<string, Value>();
  readonly #visiting = new Set<string>();

  constructor(wb: WorkbookView, opts: EvaluatorOptions = {}) {
    this.#wb = wb;
    this.#cone = opts.cone ?? (() => false);
    this.#overrides = opts.overrides ?? new Map();
  }

  /** Value of a cell: recomputed if in the cone (or overridden), otherwise its cached value. */
  cellValue(sheetName: string, row: number, col: number): Value {
    const k = cellKey(sheetName, row, col);
    const memo = this.#memo.get(k);
    if (memo !== undefined) return memo;
    const sheet = this.#wb.sheet(sheetName);
    if (!sheet) return err('#REF!');
    const cell = sheet.getCell(row, col);
    const override = this.#overrides.get(k);
    if (!override && (!cell || cell.formula === undefined || !this.#cone(sheetName, row, col))) {
      return fromCell(cell?.value);
    }
    if (this.#visiting.has(k)) return unsupported('cycle');
    this.#visiting.add(k);
    let v: Value;
    try {
      v = override ? this.evalNode(override, sheet, row, col) : this.evalFormulaCell(cell!, sheet);
    } catch (e) {
      if (e instanceof RangeError) v = unsupported('evaluation-too-deep');
      else throw e;
    } finally {
      this.#visiting.delete(k);
    }
    this.#memo.set(k, v);
    return v;
  }

  /** Evaluates a cell's own formula (ignoring the cone for the cell itself). */
  evaluateFormula(sheetName: string, row: number, col: number): Value {
    const sheet = this.#wb.sheet(sheetName);
    const cell = sheet?.getCell(row, col);
    if (!sheet || !cell || cell.formula === undefined) return fromCell(cell?.value);
    const k = cellKey(sheetName, row, col);
    this.#visiting.add(k);
    try {
      return this.evalFormulaCell(cell, sheet);
    } finally {
      this.#visiting.delete(k);
    }
  }

  private evalFormulaCell(cell: CellModel, sheet: SheetView): Value {
    const limit = cell.unsupported?.find((r) => r === 'formula-too-long' || r === 'formula-too-deep');
    if (limit) return unsupported(limit);
    if (!cell.ast) return unsupported('missing-formula');
    return this.evalNode(cell.ast, sheet, cell.row, cell.col);
  }

  /** Evaluates an AST in the context of a host cell. */
  evalNode(node: Node, sheet: SheetView, hostRow: number, hostCol: number): Value {
    const ev = (n: Node): Value => this.evalNode(n, sheet, hostRow, hostCol);
    switch (node.type) {
      case 'num': return num(node.value);
      case 'str': return node.value;
      case 'bool': return node.value;
      case 'err': return err(node.value);
      case 'ref': return this.cellValue(node.sheet ?? sheet.name, node.row, node.col);
      case 'range': return unsupported('range-in-scalar-context');
      case 'unsupported': return unsupported(node.reason);
      case 'unary': {
        // Preserve the distinction between a signed non-zero underflowing literal and exact -0.
        if (node.op === '-' && isUnderflowingNumericLiteral(node.arg)) return 0;
        const v = toNumber(ev(node.arg));
        if (typeof v !== 'number') return v;
        return node.op === '-' ? -v : v;
      }
      case 'percent': {
        const v = toNumber(ev(node.arg));
        return typeof v === 'number' ? num(v / 100) : v;
      }
      case 'binary': return this.binary(node.op, ev(node.left), ev(node.right));
      case 'call': return this.call(node, sheet, hostRow, hostCol);
    }
  }

  private binary(op: string, a: Value, b: Value): Value {
    if (isAbrupt(a)) return a; // leftmost error first
    if (isAbrupt(b)) return b;
    if (op === '&') {
      const x = toText(a);
      if (typeof x !== 'string') return x;
      const y = toText(b);
      return typeof y === 'string' ? x + y : y;
    }
    if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
      const c = compare(a, b);
      if (typeof c !== 'number') return c;
      switch (op) {
        case '=': return c === 0;
        case '<>': return c !== 0;
        case '<': return c < 0;
        case '>': return c > 0;
        case '<=': return c <= 0;
        default: return c >= 0;
      }
    }
    const x = toNumber(a);
    if (typeof x !== 'number') return x;
    const y = toNumber(b);
    if (typeof y !== 'number') return y;
    switch (op) {
      case '+': return num(x + y);
      case '-': return num(x - y);
      case '*': return num(x * y);
      case '/': return y === 0 ? err('#DIV/0!') : num(x / y);
      case '^': {
        if (x === 0 && y === 0) return err('#NUM!');
        if (x === 0 && y < 0) return err('#DIV/0!');
        const r = Math.pow(x, y);
        return Number.isNaN(r) ? err('#NUM!') : num(r);
      }
      default: return unsupported(`operator:${op}`);
    }
  }

  private call(node: Extract<Node, { type: 'call' }>, sheet: SheetView, hostRow: number, hostCol: number): Value {
    const ev = (n: Node): Value => this.evalNode(n, sheet, hostRow, hostCol);
    if (node.name === 'IF') {
      if (node.args.length < 2 || node.args.length > 3) return err('#VALUE!');
      const cond = ev(node.args[0]);
      if (isAbrupt(cond)) return cond;
      const b = toBool(cond);
      if (typeof b !== 'boolean') return b;
      if (b) return this.branch(node.args[1], ev);
      return node.args.length === 3 ? this.branch(node.args[2], ev) : false;
    }
    if (node.name === 'IFERROR') {
      if (node.args.length !== 2) return err('#VALUE!');
      const v = ev(node.args[0]);
      return isError(v) ? this.branch(node.args[1], ev) : v;
    }
    const args: Arg[] = [];
    for (const a of node.args) {
      if (a.type === 'range') {
        const vals = this.rangeValues(a, sheet);
        if (!Array.isArray(vals)) return vals;
        args.push({ kind: 'range', values: vals });
      } else {
        args.push({ kind: 'scalar', value: ev(a), ref: a.type === 'ref' });
      }
    }
    return callFunction(node.name, args);
  }

  /** IF/IFERROR branch: an empty argument evaluates to 0 like Excel. */
  private branch(n: Node, ev: (n: Node) => Value): Value {
    if (n.type === 'unsupported' && n.reason === 'empty-argument') return 0;
    return ev(n);
  }

  private rangeValues(node: Extract<Node, { type: 'range' }>, hostSheet: SheetView): Value[] | Value {
    const sheetName = node.sheet ?? hostSheet.name;
    const sheet = this.#wb.sheet(sheetName);
    if (!sheet) return err('#REF!');
    const { r0, r1, c0, c1 } = rangeBounds(node);
    if ((r1 - r0 + 1) * (c1 - c0 + 1) > MAX_RANGE_CELLS) return unsupported('range-too-large');
    const out: Value[] = [];
    // Only stored cells matter: blanks are ignored by every aggregate.
    if (c1 - c0 <= r1 - r0) {
      for (let c = c0; c <= c1; c++) {
        for (const cell of sheet.cellsInColumn(c)) {
          if (cell.row >= r0 && cell.row <= r1) out.push(this.cellValue(sheetName, cell.row, c));
        }
      }
    } else {
      for (let r = r0; r <= r1; r++) {
        for (const cell of sheet.cellsInRow(r)) {
          if (cell.col >= c0 && cell.col <= c1) out.push(this.cellValue(sheetName, r, cell.col));
        }
      }
    }
    return out;
  }
}

/** Value equality used for calibration: relative tolerance 1e-9, exact text/booleans/errors. */
export function sameValue(a: Value, cached: Value): boolean {
  if (typeof a === 'number' && typeof cached === 'number') {
    if (a === cached) return true;
    const scale = Math.max(Math.abs(a), Math.abs(cached));
    return Math.abs(a - cached) <= 1e-9 * scale;
  }
  if (typeof a === 'string' && typeof cached === 'string') return a === cached;
  if (typeof a === 'boolean' && typeof cached === 'boolean') return a === cached;
  if (isError(a) && isError(cached)) return a.code === cached.code;
  if (typeof a === 'object' && a.kind === 'blank' && typeof cached === 'object' && cached.kind === 'blank') return true;
  return false;
}
