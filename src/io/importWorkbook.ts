// Bytes -> immutable WorkbookModel.
// Order: file size -> container magic -> Stage A (XLSX: full ZIP gate; XLS: CFB/BIFF check)
// -> SheetJS -> Stage B (sheets, non-empty cells) -> model. SheetJS is injected so tests can
// prove it is never called for any input that fails Stage A.
import { addr, parseA1 } from '../core/a1.ts';
import { WorkbookModel, type CellInput, type CellValue, type ContainerType } from '../core/model.ts';
import { sha256Bytes } from '../findings/sha256.ts';
import { validateXls } from './cfb.ts';
import { classifyXlsx, outerContainer } from './fileType.ts';
import { stageA } from './guards.ts';
import { FILE_LIMITS, LimitExceeded, ParseFailure, UnsupportedFile } from './limits.ts';

/** The subset of the SheetJS API used here. */
export interface SheetJsLike {
  read(data: Uint8Array, opts: Record<string, unknown>): SheetJsWorkbook;
}
export interface SheetJsWorkbook {
  SheetNames: string[];
  Sheets: Record<string, SheetJsSheet>;
}
export type SheetJsSheet = Record<string, unknown> & { '!data'?: (SheetJsCell[] | undefined)[] };
export interface SheetJsCell { t?: string; v?: unknown; f?: string; F?: string; w?: string }

const SHEETJS_ERRORS: Record<number, string> = {
  0x00: '#NULL!', 0x07: '#DIV/0!', 0x0f: '#VALUE!', 0x17: '#REF!', 0x1d: '#NAME?', 0x24: '#NUM!', 0x2a: '#N/A',
  0x2b: '#GETTING_DATA',
};

export interface ImportOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (stage: string, pct: number) => void;
}

export interface ImportResult {
  readonly model: WorkbookModel;
  readonly stage: { readonly container: ContainerType; readonly entries?: number; readonly decompressedBytes?: number };
}

export async function importWorkbook(fileName: string, bytes: Uint8Array, xlsx: SheetJsLike, opts: ImportOptions = {}): Promise<ImportResult> {
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new LimitExceeded('A', 'file-size', bytes.length, FILE_LIMITS.maxFileBytes);
  const outer = outerContainer(bytes);
  let container: ContainerType;
  let stageInfo: ImportResult['stage'];
  opts.onProgress?.('Checking the file structure', 5);
  if (outer === 'zip') {
    const a = await stageA(bytes, { signal: opts.signal });
    container = classifyXlsx(a);
    stageInfo = { container, entries: a.structure.entries.length, decompressedBytes: a.actualTotalBytes };
  } else if (outer === 'cfb') {
    validateXls(bytes);
    container = 'xls';
    stageInfo = { container };
  } else {
    throw new UnsupportedFile('This is not an Excel workbook (.xlsx or .xls).');
  }

  // Stage A passed: only now may SheetJS see the bytes.
  opts.onProgress?.('Parsing the workbook locally', 15);
  let wb: SheetJsWorkbook;
  try {
    wb = xlsx.read(bytes, {
      type: 'array', dense: true, cellFormula: true, cellHTML: false, cellText: false, cellDates: false,
      cellStyles: false, cellNF: false, sheetStubs: false, bookVBA: false, WTF: false,
    });
  } catch (e) {
    throw new ParseFailure(`The workbook could not be parsed: ${e instanceof Error ? e.message : String(e)}`);
  }

  // Stage B: right after SheetJS returns, before building the model.
  if (wb.SheetNames.length > FILE_LIMITS.maxSheets) {
    throw new LimitExceeded('B', 'sheets', wb.SheetNames.length, FILE_LIMITS.maxSheets);
  }
  let nonEmpty = 0;
  const sheets: { name: string; cells: CellInput[] }[] = [];
  for (const name of wb.SheetNames) {
    const cells: CellInput[] = [];
    forEachCell(wb.Sheets[name], (row, col, cell) => {
      const input = toCellInput(row, col, cell);
      if (!input) return;
      if (++nonEmpty > FILE_LIMITS.maxNonEmptyCells) {
        throw new LimitExceeded('B', 'non-empty-cells', nonEmpty, FILE_LIMITS.maxNonEmptyCells);
      }
      cells.push(input);
    });
    sheets.push({ name, cells });
  }
  opts.onProgress?.('Building the workbook model', 30);
  const model = new WorkbookModel({ fileName, container, sha256: sha256Bytes(bytes), sheets });
  return { model, stage: stageInfo };
}

function forEachCell(ws: SheetJsSheet | undefined, fn: (row: number, col: number, cell: SheetJsCell) => void): void {
  if (!ws) return;
  const dense = ws['!data'];
  if (Array.isArray(dense)) {
    dense.forEach((rowArr, r) => rowArr?.forEach((cell, c) => { if (cell) fn(r, c, cell); }));
    return;
  }
  for (const key of Object.keys(ws)) {
    if (key.startsWith('!')) continue;
    const ref = parseA1(key);
    if (ref) fn(ref.row, ref.col, ws[key] as SheetJsCell);
  }
}

function toCellInput(row: number, col: number, cell: SheetJsCell): CellInput | null {
  let value: CellValue = null;
  switch (cell.t) {
    case 'n':
      if (typeof cell.v === 'number' && !Number.isFinite(cell.v)) {
        // A worksheet cannot hold NaN or an infinity; never coerce it into a valid number.
        throw new ParseFailure(`The workbook contains a non-finite number at ${addr(row, col)}; it is not a valid worksheet value.`);
      }
      value = typeof cell.v === 'number' ? cell.v : null;
      break;
    case 's': case 'str': value = typeof cell.v === 'string' ? cell.v : null; break;
    case 'b': value = cell.v === true; break;
    case 'e': value = { error: typeof cell.v === 'number' ? SHEETJS_ERRORS[cell.v] ?? `#ERR${cell.v}` : String(cell.w ?? '#VALUE!') }; break;
    case 'd':
      if (cell.v instanceof Date && !Number.isFinite(cell.v.getTime())) {
        throw new ParseFailure(`The workbook contains an invalid date at ${addr(row, col)}.`);
      }
      value = cell.v instanceof Date ? cell.v.getTime() : null;
      break;
    default: value = null;
  }
  const formula = typeof cell.f === 'string' && cell.f.length > 0 ? cell.f : undefined;
  if (formula === undefined && (value === null || value === '')) return null;
  const input: CellInput = { row, col, value };
  if (formula !== undefined) {
    input.formula = formula;
    if (typeof cell.F === 'string') input.extraUnsupported = ['array-formula'];
  }
  return input;
}
