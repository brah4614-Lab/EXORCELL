// Read-only workbook model. Cells live in private class fields; every object handed
// to callers is frozen or a fresh frozen copy, so no Map, Set or array is reachable.
// Fix previews use Overlay, a copy-on-write view with the same read API.
import { MAX_COLS_XLS, MAX_COLS_XLSX, MAX_ROWS_XLS, MAX_ROWS_XLSX } from './a1.ts';
import type { ErrorCode, Node } from './parser/ast.ts';
import { parseFormula } from './parser/parser.ts';
import { patternOf } from './r1c1.ts';
import { collectUnsupported } from './parser/ast.ts';

export type ContainerType = 'xlsx' | 'xls' | 'unknown';
export type CellValue = number | string | boolean | null | Readonly<{ error: ErrorCode | string }>;

export interface CellModel {
  readonly row: number;
  readonly col: number;
  readonly value: CellValue;
  readonly formula?: string;
  readonly pattern?: string;
  readonly unsupported?: readonly string[];
  readonly ast?: Node;
}

export interface Limits { readonly maxRows: number; readonly maxCols: number }

export const LIMITS: Readonly<Record<ContainerType, Limits>> = Object.freeze({
  xls: Object.freeze({ maxRows: MAX_ROWS_XLS, maxCols: MAX_COLS_XLS }),
  xlsx: Object.freeze({ maxRows: MAX_ROWS_XLSX, maxCols: MAX_COLS_XLSX }),
  unknown: Object.freeze({ maxRows: MAX_ROWS_XLSX, maxCols: MAX_COLS_XLSX }),
});

/** Smallest positive normal binary64 as Excel writes it; smaller magnitudes are not worksheet values. */
export const MIN_WORKSHEET_NORMAL = 2.22507385850721e-308;

/** Excel worksheet numeric domain: non-zero subnormals become +0; exact -0 is preserved. */
export function canonicalNumber(x: number): number {
  return x !== 0 && Math.abs(x) < MIN_WORKSHEET_NORMAL ? 0 : x;
}

export interface SheetView {
  readonly name: string;
  readonly lastRow: number;
  readonly lastCol: number;
  getCell(row: number, col: number): CellModel | undefined;
  cellsInRow(row: number): readonly CellModel[];
  cellsInColumn(col: number): readonly CellModel[];
  entries(): IterableIterator<CellModel>;
}

export interface WorkbookView {
  readonly fileName: string;
  readonly container: ContainerType;
  readonly limits: Limits;
  readonly sha256: string;
  sheet(name: string): SheetView | undefined;
  sheets(): readonly SheetView[];
}

export interface CellInput {
  row: number;
  col: number;
  value: CellValue;
  formula?: string;
  /** Import-time unsupported reasons not visible in the formula text (e.g. array formulas). */
  extraUnsupported?: readonly string[];
}

const key = (row: number, col: number): number => row * MAX_COLS_XLSX + col;

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}

/** Builds a frozen cell: parses its formula once, computes the pattern and unsupported reasons. */
export function makeCell(input: CellInput): CellModel {
  let value = input.value;
  if (typeof value === 'number') {
    // Model invariant: worksheet numbers are finite. Callers reject non-finite input before
    // this point (import raises ParseFailure); nothing here is clamped or replaced.
    if (!Number.isFinite(value)) throw new RangeError(`non-finite cell value at row ${input.row}, col ${input.col}`);
    value = canonicalNumber(value);
  }
  else if (value !== null && typeof value === 'object') value = Object.freeze({ error: value.error });
  const cell: { -readonly [K in keyof CellModel]: CellModel[K] } = { row: input.row, col: input.col, value };
  if (input.formula !== undefined) {
    const formula = input.formula.startsWith('=') ? input.formula.slice(1) : input.formula;
    const parsed = parseFormula(formula);
    cell.formula = formula;
    cell.ast = deepFreeze(parsed.ast);
    cell.pattern = patternOf(parsed.ast, input.row, input.col);
    const reasons = [...(parsed.limit ? [parsed.limit] : collectUnsupported(parsed.ast)), ...(input.extraUnsupported ?? [])];
    if (reasons.length > 0) cell.unsupported = Object.freeze([...new Set(reasons)]);
  }
  return Object.freeze(cell);
}

export function isEmptyCell(c: CellModel | undefined): boolean {
  return !c || (c.formula === undefined && (c.value === null || c.value === ''));
}

export class Sheet implements SheetView {
  readonly name: string;
  readonly lastRow: number;
  readonly lastCol: number;
  #cells: Map<number, CellModel>;
  #rows: Map<number, CellModel[]>;
  #cols: Map<number, CellModel[]>;

  constructor(name: string, cells: Iterable<CellModel>) {
    this.name = name;
    this.#cells = new Map();
    this.#rows = new Map();
    this.#cols = new Map();
    let lastRow = -1;
    let lastCol = -1;
    for (const c of cells) {
      if (!Object.isFrozen(c)) throw new TypeError('cells must be frozen');
      this.#cells.set(key(c.row, c.col), c);
    }
    for (const c of this.#cells.values()) {
      if (isEmptyCell(c)) continue;
      lastRow = Math.max(lastRow, c.row);
      lastCol = Math.max(lastCol, c.col);
    }
    const sorted = [...this.#cells.values()].sort((a, b) => a.row - b.row || a.col - b.col);
    for (const c of sorted) {
      (this.#rows.get(c.row) ?? this.#rows.set(c.row, []).get(c.row)!).push(c);
      (this.#cols.get(c.col) ?? this.#cols.set(c.col, []).get(c.col)!).push(c);
    }
    for (const list of this.#cols.values()) list.sort((a, b) => a.row - b.row);
    this.lastRow = lastRow;
    this.lastCol = lastCol;
    Object.freeze(this);
  }

  get cellCount(): number { return this.#cells.size; }
  getCell(row: number, col: number): CellModel | undefined { return this.#cells.get(key(row, col)); }
  cellsInRow(row: number): readonly CellModel[] { return Object.freeze([...(this.#rows.get(row) ?? [])]); }
  cellsInColumn(col: number): readonly CellModel[] { return Object.freeze([...(this.#cols.get(col) ?? [])]); }
  /** Row indexes that hold at least one cell, ascending (a fresh frozen array). */
  rowIndexes(): readonly number[] { return Object.freeze([...this.#rows.keys()].sort((a, b) => a - b)); }
  colIndexes(): readonly number[] { return Object.freeze([...this.#cols.keys()].sort((a, b) => a - b)); }
  *entries(): IterableIterator<CellModel> { yield* [...this.#cells.values()]; }
}

export interface WorkbookInit {
  fileName: string;
  container: ContainerType;
  sha256: string;
  sheets: readonly { name: string; cells: readonly CellInput[] }[];
}

export class WorkbookModel implements WorkbookView {
  readonly fileName: string;
  readonly container: ContainerType;
  readonly limits: Limits;
  readonly sha256: string;
  #sheets: Sheet[];

  constructor(init: WorkbookInit) {
    this.fileName = init.fileName;
    this.container = init.container;
    this.limits = LIMITS[init.container];
    this.sha256 = init.sha256;
    this.#sheets = init.sheets.map((s) => new Sheet(s.name, s.cells.map(makeCell)));
    Object.freeze(this);
  }

  sheet(name: string): Sheet | undefined { return this.#sheets.find((s) => s.name === name); }
  sheets(): readonly Sheet[] { return Object.freeze([...this.#sheets]); }
  sheetIndex(name: string): number { return this.#sheets.findIndex((s) => s.name === name); }
}

/** Copy-on-write view of one sheet with some cells replaced. */
class OverlaySheet implements SheetView {
  readonly name: string;
  readonly lastRow: number;
  readonly lastCol: number;
  #base: SheetView;
  #changed: Map<number, CellModel>;

  constructor(base: SheetView, changed: Map<number, CellModel>) {
    this.#base = base;
    this.#changed = changed;
    this.name = base.name;
    let lr = base.lastRow;
    let lc = base.lastCol;
    for (const c of changed.values()) {
      if (!isEmptyCell(c)) { lr = Math.max(lr, c.row); lc = Math.max(lc, c.col); }
    }
    this.lastRow = lr;
    this.lastCol = lc;
    Object.freeze(this);
  }

  getCell(row: number, col: number): CellModel | undefined {
    return this.#changed.get(key(row, col)) ?? this.#base.getCell(row, col);
  }
  cellsInRow(row: number): readonly CellModel[] {
    const out = this.#base.cellsInRow(row).map((c) => this.#changed.get(key(c.row, c.col)) ?? c);
    for (const c of this.#changed.values()) if (c.row === row && !this.#base.getCell(c.row, c.col)) out.push(c);
    return Object.freeze(out.sort((a, b) => a.col - b.col));
  }
  cellsInColumn(col: number): readonly CellModel[] {
    const out = this.#base.cellsInColumn(col).map((c) => this.#changed.get(key(c.row, c.col)) ?? c);
    for (const c of this.#changed.values()) if (c.col === col && !this.#base.getCell(c.row, c.col)) out.push(c);
    return Object.freeze(out.sort((a, b) => a.row - b.row));
  }
  *entries(): IterableIterator<CellModel> {
    for (const c of this.#base.entries()) yield this.#changed.get(key(c.row, c.col)) ?? c;
    for (const c of this.#changed.values()) if (!this.#base.getCell(c.row, c.col)) yield c;
  }
}

export class Overlay implements WorkbookView {
  readonly fileName: string;
  readonly container: ContainerType;
  readonly limits: Limits;
  readonly sha256: string;
  #base: WorkbookView;
  #sheets: SheetView[];

  /** `changes` are new cell contents keyed by sheet name; the base model is never touched. */
  constructor(base: WorkbookView, changes: readonly { sheet: string; cell: CellInput }[]) {
    this.#base = base;
    this.fileName = base.fileName;
    this.container = base.container;
    this.limits = base.limits;
    this.sha256 = base.sha256;
    const bySheet = new Map<string, Map<number, CellModel>>();
    for (const ch of changes) {
      const m = bySheet.get(ch.sheet) ?? bySheet.set(ch.sheet, new Map()).get(ch.sheet)!;
      m.set(key(ch.cell.row, ch.cell.col), makeCell(ch.cell));
    }
    this.#sheets = base.sheets().map((s) => (bySheet.has(s.name) ? new OverlaySheet(s, bySheet.get(s.name)!) : s));
    Object.freeze(this);
  }

  get base(): WorkbookView { return this.#base; }
  sheet(name: string): SheetView | undefined { return this.#sheets.find((s) => s.name === name); }
  sheets(): readonly SheetView[] { return Object.freeze([...this.#sheets]); }
}
