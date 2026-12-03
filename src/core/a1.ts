// A1 addressing: (row, col) <-> "A1" text, absolute markers, ranges.
// Rows and columns are 0-based internally.

export const MAX_ROWS_XLSX = 1_048_576;
export const MAX_COLS_XLSX = 16_384;
export const MAX_ROWS_XLS = 65_536;
export const MAX_COLS_XLS = 256;

export interface CellRef {
  readonly row: number;
  readonly col: number;
  readonly absRow: boolean;
  readonly absCol: boolean;
}

export interface RangeRef {
  readonly start: CellRef;
  readonly end: CellRef;
}

const A1_RE = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})$/;

/** 0 -> "A", 25 -> "Z", 26 -> "AA". */
export function colToLetters(col: number): string {
  if (!Number.isInteger(col) || col < 0 || col >= MAX_COLS_XLSX) {
    throw new RangeError(`column out of range: ${col}`);
  }
  let n = col + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** "A" -> 0; returns -1 when the letters are not a valid column. */
export function lettersToCol(letters: string): number {
  if (!/^[A-Za-z]{1,3}$/.test(letters)) return -1;
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  const col = n - 1;
  return col < MAX_COLS_XLSX ? col : -1;
}

/** Parses "$B$7" -> { row: 6, col: 1, absRow: true, absCol: true }; null if invalid. */
export function parseA1(text: string): CellRef | null {
  const m = A1_RE.exec(text);
  if (!m) return null;
  const col = lettersToCol(m[2]);
  const row = Number(m[4]) - 1;
  if (col < 0 || row < 0 || row >= MAX_ROWS_XLSX || m[4].startsWith('0')) return null;
  return { row, col, absRow: m[3] === '$', absCol: m[1] === '$' };
}

export function formatA1(ref: CellRef): string {
  return `${ref.absCol ? '$' : ''}${colToLetters(ref.col)}${ref.absRow ? '$' : ''}${ref.row + 1}`;
}

/** Plain relative address for display and IDs. */
export function addr(row: number, col: number): string {
  return `${colToLetters(col)}${row + 1}`;
}

export function parseRange(text: string): RangeRef | null {
  const parts = text.split(':');
  if (parts.length === 1) {
    const c = parseA1(parts[0]);
    return c ? { start: c, end: c } : null;
  }
  if (parts.length !== 2) return null;
  const a = parseA1(parts[0]);
  const b = parseA1(parts[1]);
  return a && b ? { start: a, end: b } : null;
}

export function formatRange(r: RangeRef): string {
  const s = formatA1(r.start);
  const e = formatA1(r.end);
  return s === e && r.start.absRow === r.end.absRow && r.start.absCol === r.end.absCol ? s : `${s}:${e}`;
}

/** Normalized bounds of a range (start <= end on both axes). */
export function rangeBounds(r: { start: { row: number; col: number }; end: { row: number; col: number } }) {
  return {
    r0: Math.min(r.start.row, r.end.row),
    r1: Math.max(r.start.row, r.end.row),
    c0: Math.min(r.start.col, r.end.col),
    c1: Math.max(r.start.col, r.end.col),
  };
}

/** Sheet names that need quoting in formulas: anything but [A-Za-z0-9_.]. */
export function quoteSheetName(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && parseA1(name) === null ? name : `'${name.replace(/'/g, "''")}'`;
}
