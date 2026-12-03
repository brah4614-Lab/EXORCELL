// Test helpers: build workbook models from compact A1 maps.
import { parseA1 } from '../src/core/a1.ts';
import { WorkbookModel, type CellInput, type CellValue, type ContainerType } from '../src/core/model.ts';

export type Grid = Record<string, CellValue | `=${string}` | { f: string; v: CellValue }>;

/** '=...' strings become formulas without a cached value; { f, v } carries a cached value. */
export function cellsFrom(grid: Grid): CellInput[] {
  return Object.entries(grid).map(([a1, v]) => {
    const ref = parseA1(a1);
    if (!ref) throw new Error(`bad address ${a1}`);
    if (typeof v === 'string' && v.startsWith('=')) return { row: ref.row, col: ref.col, value: null, formula: v.slice(1) };
    if (v !== null && typeof v === 'object' && 'f' in v) return { row: ref.row, col: ref.col, value: v.v, formula: v.f };
    return { row: ref.row, col: ref.col, value: v as CellValue };
  });
}

export function workbook(sheets: Record<string, Grid>, container: ContainerType = 'xlsx'): WorkbookModel {
  return new WorkbookModel({
    fileName: 'test.xlsx', container, sha256: '0'.repeat(64),
    sheets: Object.entries(sheets).map(([name, grid]) => ({ name, cells: cellsFrom(grid) })),
  });
}
