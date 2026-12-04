// Evaluator value domain and coercions (semantics table in .kiro/steering/tech.md).
import type { ErrorCode } from '../parser/ast.ts';
import type { CellValue } from '../model.ts';
import { canonicalNumber, hasNonZeroDecimalSignificand } from '../numericDomain.ts';

export interface Blank { readonly kind: 'blank' }
export interface ExcelError { readonly kind: 'error'; readonly code: ErrorCode }
export interface Unsupported { readonly kind: 'unsupported'; readonly reason: string }
export type Value = number | string | boolean | Blank | ExcelError | Unsupported;

export const BLANK: Blank = Object.freeze({ kind: 'blank' });
const errCache = new Map<string, ExcelError>();
export function err(code: ErrorCode): ExcelError {
  let e = errCache.get(code);
  if (!e) { e = Object.freeze({ kind: 'error', code }); errCache.set(code, e); }
  return e;
}
export function unsupported(reason: string): Unsupported {
  return Object.freeze({ kind: 'unsupported', reason });
}

export const isError = (v: Value): v is ExcelError => typeof v === 'object' && v.kind === 'error';
export const isUnsupported = (v: Value): v is Unsupported => typeof v === 'object' && v.kind === 'unsupported';
export const isBlank = (v: Value): v is Blank => typeof v === 'object' && v.kind === 'blank';
/** Error or Unsupported: values that short-circuit ordinary operations. */
export const isAbrupt = (v: Value): v is ExcelError | Unsupported => isError(v) || isUnsupported(v);

const KNOWN_ERRORS = new Set(['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!', '#NULL!']);

/** Converts a stored cell value into an evaluator value. */
export function fromCell(v: CellValue | undefined): Value {
  if (v === undefined || v === null || v === '') return v === '' ? '' : BLANK;
  if (typeof v === 'number') return Number.isFinite(v) ? canonicalNumber(v) : err('#NUM!');
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  return KNOWN_ERRORS.has(v.error) ? err(v.error as ErrorCode) : unsupported(`error-literal:${v.error}`);
}

/** Canonicalizes a computed number into the worksheet domain; non-finite -> #NUM!. */
export function num(x: number): number | ExcelError {
  return Number.isFinite(x) ? canonicalNumber(x) : err('#NUM!');
}

const NUMERIC_TEXT = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/;

/** Direct-arithmetic coercion: blank 0, booleans 1/0, numeric text, other text #VALUE!. */
export function toNumber(v: Value): number | ExcelError | Unsupported {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') {
    if (v.trim() === '' || !NUMERIC_TEXT.test(v)) return err('#VALUE!');
    // Text naming a number outside the binary64 range is not numeric text: #VALUE!, as for
    // any other text (it is not converted to an infinity or a clamped value).
    const text = v.trim();
    const x = Number(text);
    if (!Number.isFinite(x)) return err('#VALUE!');
    // Number("-1e-400") is IEEE -0. The source decimal is non-zero, so worksheet
    // underflow must become +0; exact zero text such as "-0" keeps its sign.
    if (x === 0 && hasNonZeroDecimalSignificand(text)) return 0;
    return canonicalNumber(x);
  }
  if (isBlank(v)) return 0;
  return v;
}

/** Excel "General" number to text (15 significant digits). */
export function numberToText(x: number): string {
  if (Object.is(x, -0) || x === 0) return '0';
  const a = Math.abs(x);
  const p = Number(x.toPrecision(15));
  if (a >= 1e-9 && a < 1e15) return String(p);
  const [m, e] = p.toExponential().split('e');
  const exp = Number(e);
  return `${m.replace(/\.?0+$/, '')}E${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
}

export function toText(v: Value): string | ExcelError | Unsupported {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return numberToText(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (isBlank(v)) return '';
  return v;
}

/** Condition truthiness for IF/AND/OR/NOT; text gives #VALUE!. */
export function toBool(v: Value): boolean | ExcelError | Unsupported {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (isBlank(v)) return false;
  if (typeof v === 'string') {
    const u = v.toUpperCase();
    if (u === 'TRUE') return true;
    if (u === 'FALSE') return false;
    return err('#VALUE!');
  }
  return v;
}

/** Display form used by the UI and exports. Unsupported is never shown as a number. */
export function displayValue(v: Value): string {
  if (typeof v === 'number') return numberToText(v);
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (isBlank(v)) return '';
  if (isError(v)) return v.code;
  return `cannot evaluate: ${v.reason}`;
}

/** JSON-safe representation for worker messages. */
export function serializeValue(v: Value): number | string | boolean | null | { error: string } | { unsupported: string } {
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  if (isBlank(v)) return null;
  if (isError(v)) return { error: v.code };
  return { unsupported: v.reason };
}
