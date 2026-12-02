// Supported worksheet functions. IF and IFERROR are lazy and handled by the evaluator.
import {
  err, isAbrupt, isBlank, isError, num, toBool, toNumber, type ExcelError, type Unsupported, type Value,
} from './values.ts';
import { excelRound } from './round.ts';

/** An evaluated argument: a range (cell values) or a single value. `ref` marks a direct cell reference. */
export type Arg = { kind: 'range'; values: readonly Value[] } | { kind: 'scalar'; value: Value; ref: boolean };

type Abrupt = ExcelError | Unsupported;

/** Numbers for SUM/AVERAGE/MIN/MAX: ranges and references skip text/booleans/blanks; literals coerce. */
function collectNumbers(args: readonly Arg[]): number[] | Abrupt {
  const out: number[] = [];
  for (const a of args) {
    if (a.kind === 'range' || a.ref) {
      const vals = a.kind === 'range' ? a.values : [a.value];
      for (const v of vals) {
        if (typeof v === 'number') out.push(v);
        else if (isAbrupt(v)) return v;
      }
    } else {
      const v = a.value;
      if (isAbrupt(v)) return v;
      if (isBlank(v)) continue;
      const n = toNumber(v);
      if (typeof n !== 'number') return n;
      out.push(n);
    }
  }
  return out;
}

function sum(xs: number[]): number | ExcelError {
  let s = 0;
  for (const x of xs) s += x;
  return num(s);
}

function logicals(args: readonly Arg[]): boolean[] | Abrupt {
  const out: boolean[] = [];
  for (const a of args) {
    if (a.kind === 'range' || a.ref) {
      for (const v of a.kind === 'range' ? a.values : [a.value]) {
        if (isAbrupt(v)) return v;
        if (typeof v === 'boolean') out.push(v);
        else if (typeof v === 'number') out.push(v !== 0);
      }
    } else {
      const b = toBool(a.value);
      if (typeof b !== 'boolean') return b;
      out.push(b);
    }
  }
  return out;
}

function scalar(a: Arg | undefined): Value {
  if (!a) return err('#VALUE!');
  if (a.kind === 'range') return a.values.length === 1 ? a.values[0] : err('#VALUE!');
  return a.value;
}

export function callFunction(name: string, args: readonly Arg[]): Value {
  switch (name) {
    case 'SUM': {
      const xs = collectNumbers(args);
      return Array.isArray(xs) ? sum(xs) : xs;
    }
    case 'AVERAGE': {
      const xs = collectNumbers(args);
      if (!Array.isArray(xs)) return xs;
      if (xs.length === 0) return err('#DIV/0!');
      const s = sum(xs);
      return typeof s === 'number' ? num(s / xs.length) : s;
    }
    case 'MIN':
    case 'MAX': {
      const xs = collectNumbers(args);
      if (!Array.isArray(xs)) return xs;
      if (xs.length === 0) return 0;
      let m = xs[0];
      for (const x of xs) m = name === 'MIN' ? (x < m ? x : m) : (x > m ? x : m);
      return m;
    }
    case 'COUNT': {
      // Excel COUNT ignores errors and text in ranges; literal numeric values count.
      let c = 0;
      for (const a of args) {
        if (a.kind === 'range' || a.ref) {
          for (const v of a.kind === 'range' ? a.values : [a.value]) if (typeof v === 'number') c++;
        } else if (typeof a.value === 'number' || typeof a.value === 'boolean') c++;
        else if (typeof a.value === 'string' && typeof toNumber(a.value) === 'number') c++;
        else if (a.value !== null && typeof a.value === 'object' && a.value.kind === 'unsupported') return a.value;
      }
      return c;
    }
    case 'COUNTA': {
      let c = 0;
      for (const a of args) {
        for (const v of a.kind === 'range' ? a.values : [a.value]) {
          if (typeof v === 'object' && v.kind === 'unsupported') return v;
          if (!isBlank(v)) c++;
        }
      }
      return c;
    }
    case 'ROUND': {
      if (args.length !== 2) return err('#VALUE!');
      const x = toNumber(scalar(args[0]));
      if (typeof x !== 'number') return x;
      const n = toNumber(scalar(args[1]));
      if (typeof n !== 'number') return n;
      const r = excelRound(x, n);
      return typeof r === 'number' ? r : err(r);
    }
    case 'ABS': {
      if (args.length !== 1) return err('#VALUE!');
      const x = toNumber(scalar(args[0]));
      return typeof x === 'number' ? Math.abs(x) : x;
    }
    case 'AND':
    case 'OR': {
      const bs = logicals(args);
      if (!Array.isArray(bs)) return bs;
      if (bs.length === 0) return err('#VALUE!');
      return name === 'AND' ? bs.every(Boolean) : bs.some(Boolean);
    }
    case 'NOT': {
      if (args.length !== 1) return err('#VALUE!');
      const b = toBool(scalar(args[0]));
      return typeof b === 'boolean' ? !b : b;
    }
    default:
      return { kind: 'unsupported', reason: `function:${name}` };
  }
}

/** Excel type ordering for comparisons: numbers < text < booleans. */
export function compare(a: Value, b: Value): number | Abrupt {
  if (isAbrupt(a)) return a;
  if (isAbrupt(b)) return b;
  const rank = (v: Value): number => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
  let x: Value = a;
  let y: Value = b;
  if (isBlank(x) && isBlank(y)) return 0;
  if (isBlank(x)) x = typeof y === 'number' ? 0 : typeof y === 'string' ? '' : false;
  if (isBlank(y)) y = typeof x === 'number' ? 0 : typeof x === 'string' ? '' : false;
  const rx = rank(x);
  const ry = rank(y);
  if (rx !== ry) return rx - ry;
  if (typeof x === 'number' && typeof y === 'number') return x === y ? 0 : x < y ? -1 : 1;
  if (typeof x === 'string' && typeof y === 'string') {
    const u = x.toUpperCase();
    const v = y.toUpperCase();
    return u === v ? 0 : u < v ? -1 : 1;
  }
  return Number(x) - Number(y);
}

export { isError };
