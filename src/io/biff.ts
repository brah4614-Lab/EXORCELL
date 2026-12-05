// BIFF record-level preflight for legacy XLS. The validator checks the globals and every
// worksheet substream before SheetJS sees the CFB bytes. It counts every BIFF record, cell,
// row extent and declared range; the parser never allocates a workbook-sized grid itself.
import { FILE_LIMITS, InvalidArchive, LimitExceeded, UnsupportedFile } from './limits.ts';

export const BIFF_MAX_RECORDS = 350000;
export const BIFF_MAX_CELLS = 262144;

const REC_BOF = 0x0809;
const REC_EOF = 0x000a;
const MAX_RECORD_DATA_BIFF5 = 2080;
const MAX_RECORD_DATA_BIFF8 = 8224;
const REC_BOUNDSHEET = 0x0085;
const REC_SST = 0x00fc;
const REC_CONTINUE = 0x003c;
const CONTINUABLE_GLOBAL_RECORDS = new Set([REC_SST, 0x01ae, 0x00eb]); // SST, SupBook, MsoDrawingGroup
const DT_WORKBOOK_GLOBALS = 0x0005;
const SHEET_BOF: Readonly<Record<number, number>> = { 0: 0x0010, 2: 0x0020 };
const NAME_FORBIDDEN = /[\u0000\u0003:\/\\*?\[\]]/;
const CELL_RECORDS = new Set([0x0201, 0x0203, 0x0204, 0x0205, 0x0006, 0x027e, 0x00fd, 0x00d6]);

const BIFF_LIMITS = Object.freeze({
  maxRecords: BIFF_MAX_RECORDS,
  maxCells: BIFF_MAX_CELLS,
  // Bound worksheet row/array metadata as well as cell-driven grids. The cap preserves
  // the 269,752-cell / 335,288 row-slot stress workbook and the built-in PHE replica.
  maxDenseSlots: 335_536,
  maxSharedStrings: 100_000,
  maxSheets: FILE_LIMITS.maxSheets,
  maxRows: 65_536,
  maxColumns: 256,
});

interface Sheet { pos: number; dt: number; name: string }
export type BiffVersion = 'BIFF8' | 'BIFF5';
/** Reads len bytes at off from the logical CFB stream. */
export type StreamReader = (off: number, len: number) => Uint8Array;

const fail = (d: string): never => { throw new InvalidArchive('malformed legacy XLS container', d); };
const u16 = (read: StreamReader, off: number): number => {
  const b = read(off, 2);
  return b[0] | (b[1] << 8);
};
const u32 = (read: StreamReader, off: number): number => {
  const b = read(off, 4);
  return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
};

class WorkbookBudget {
  records = 0;
  cells = 0;
  denseSlots = 0;
  sstTotal = 0;
  sstUnique = 0;
  hasSst = false;
  hasLabelSst = false;

  addRecord(): void {
    this.records++;
    if (this.records > BIFF_LIMITS.maxRecords) {
      throw new LimitExceeded('A', 'biff-records', this.records, BIFF_LIMITS.maxRecords);
    }
  }

  addCells(count: number): void {
    this.cells += count;
    if (this.cells > BIFF_LIMITS.maxCells) {
      throw new LimitExceeded('A', 'biff-cell-records', this.cells, BIFF_LIMITS.maxCells);
    }
  }

  finishSheet(slots: number): void {
    this.denseSlots += slots;
    if (this.denseSlots > BIFF_LIMITS.maxDenseSlots) {
      throw new LimitExceeded('A', 'biff-dense-slots', this.denseSlots, BIFF_LIMITS.maxDenseSlots);
    }
  }

  setSst(total: number, unique: number): void {
    if (this.hasSst) fail('duplicate SST record');
    this.hasSst = true;
    if (unique > total) fail('SST unique string count exceeds total string count');
    if (total > BIFF_LIMITS.maxSharedStrings || unique > BIFF_LIMITS.maxSharedStrings) {
      throw new LimitExceeded('A', 'biff-shared-strings', Math.max(total, unique), BIFF_LIMITS.maxSharedStrings);
    }
    this.sstTotal = total;
    this.sstUnique = unique;
  }

  checkLabelSst(index: number): void {
    this.hasLabelSst = true;
    if (!this.hasSst) fail('LABELSST appears before or without an SST record');
    if (index >= this.sstUnique) fail(`LABELSST shared-string index ${index} is outside the SST table (${this.sstUnique})`);
  }
}

class SheetBudget {
  private maxRowExclusive = 0;
  private maxColumnExclusive = 0;
  private dimensionSlots = 0;
  private formulaRangeSlots = 0;
  private readonly rowEnds = new Map<number, number>();
  private readonly seenCells = new Set<number>();
  private readonly workbook: WorkbookBudget;
  private readonly name: string;
  private readonly maxRows: number;

  constructor(workbook: WorkbookBudget, name: string, maxRows: number) {
    this.workbook = workbook;
    this.name = name;
    this.maxRows = maxRows;
  }

  private checkRow(row: number): void {
    if (row >= this.maxRows) fail(this.name + ': row index ' + row + ' exceeds this BIFF version limit ' + (this.maxRows - 1));
  }

  addRowRecord(row: number): void {
    this.checkRow(row);
    this.maxRowExclusive = Math.max(this.maxRowExclusive, row + 1);
  }

  addCell(row: number, column: number, count = 1): void {
    this.checkRow(row);
    if (count < 1 || column < 0 || column + count > BIFF_LIMITS.maxColumns) {
      fail(`${this.name}: cell range at row ${row}, column ${column} with count ${count} exceeds BIFF bounds`);
    }
    this.workbook.addCells(count);
    for (let offset = 0; offset < count; offset++) {
      const col = column + offset;
      const key = row * BIFF_LIMITS.maxColumns + col;
      if (this.seenCells.has(key)) fail(`${this.name}: duplicate cell record at row ${row}, column ${col}`);
      this.seenCells.add(key);
    }
    this.rowEnds.set(row, Math.max(this.rowEnds.get(row) ?? 0, column + count));
    this.maxRowExclusive = Math.max(this.maxRowExclusive, row + 1);
    this.maxColumnExclusive = Math.max(this.maxColumnExclusive, column + count);
    this.checkArea(this.maxRowExclusive * this.maxColumnExclusive);
  }

  addDimension(rowFirst: number, rowLast: number, colFirst: number, colLast: number): void {
    if (rowFirst > rowLast || rowLast > this.maxRows || colFirst > colLast || colLast > BIFF_LIMITS.maxColumns) {
      fail(`${this.name}: invalid DIMENSIONS bounds [${rowFirst},${rowLast}) x [${colFirst},${colLast})`);
    }
    this.maxRowExclusive = Math.max(this.maxRowExclusive, rowLast);
    this.maxColumnExclusive = Math.max(this.maxColumnExclusive, colLast);
    const slots = this.maxRowExclusive * this.maxColumnExclusive;
    this.dimensionSlots = Math.max(this.dimensionSlots, slots);
    this.checkArea(slots);
  }

  addFormulaRange(rowFirst: number, rowLast: number, colFirst: number, colLast: number, record: string): void {
    if (rowFirst > rowLast || rowLast >= this.maxRows || colFirst > colLast || colLast >= BIFF_LIMITS.maxColumns) {
      fail(`${this.name}: invalid ${record} cell range`);
    }
    this.maxRowExclusive = Math.max(this.maxRowExclusive, rowLast + 1);
    this.maxColumnExclusive = Math.max(this.maxColumnExclusive, colLast + 1);
    const slots = this.maxRowExclusive * this.maxColumnExclusive;
    this.formulaRangeSlots = Math.max(this.formulaRangeSlots, slots);
    this.checkArea(slots);
  }

  private checkArea(slots: number): void {
    if (slots > BIFF_LIMITS.maxDenseSlots) {
      throw new LimitExceeded('A', 'biff-dense-slots', slots, BIFF_LIMITS.maxDenseSlots);
    }
  }

  finish(): void {
    let rowSlots = this.maxRowExclusive;
    for (const endColumn of this.rowEnds.values()) rowSlots += endColumn;
    const denseFootprint = this.maxRowExclusive * this.maxColumnExclusive;
    this.checkArea(denseFootprint);
    this.workbook.finishSheet(Math.max(rowSlots, denseFootprint, this.dimensionSlots, this.formulaRangeSlots));
  }
}

function readBoundSheet(read: StreamReader, at: number, len: number, biff8: boolean, names: Set<string>): Sheet {
  if (len < 8) fail(`BoundSheet record length ${len}`);
  const b = read(at, len);
  const pos = (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
  if ((b[4] & 3) > 2) fail('BoundSheet hidden state');
  const dt = b[5];
  if (dt === 1 || dt === 6) throw new UnsupportedFile('Macro and VBA sheets are not supported.');
  if (!(dt in SHEET_BOF)) fail(`BoundSheet sheet type ${dt}`);
  const cch = b[6];
  if (cch < 1 || cch > 31) fail(`BoundSheet name length ${cch}`);
  const wide = biff8 && b.length > 7 && (b[7] & 1) === 1;
  if (biff8 && (b[7] & 0xfe) !== 0) fail('BoundSheet name flags');
  if (len !== (biff8 ? 8 : 7) + cch * (wide ? 2 : 1)) fail('BoundSheet name does not fill its record');
  let name = '';
  for (let i = 0; i < cch; i++) {
    const o = (biff8 ? 8 : 7) + i * (wide ? 2 : 1);
    name += String.fromCharCode(wide ? b[o] | (b[o + 1] << 8) : b[o]);
  }
  if (NAME_FORBIDDEN.test(name) || name.startsWith("'") || name.endsWith("'")) fail('BoundSheet name has a forbidden character');
  const key = name.toUpperCase();
  if (names.has(key)) fail('duplicate sheet name');
  names.add(key);
  return { pos, dt, name };
}

function inspectWorksheetRecord(read: StreamReader, at: number, len: number, rid: number, biff8: boolean, sheet: SheetBudget, budget: WorkbookBudget): void {
  if (CELL_RECORDS.has(rid)) {
    if (len < 6) fail('cell record is shorter than its row/column/XF header');
    const row = u16(read, at);
    const col = u16(read, at + 2);
    if (rid === 0x00fd) {
      if (!biff8 || len < 10) fail('invalid BIFF LABELSST record');
      budget.checkLabelSst(u32(read, at + 6));
    }
    sheet.addCell(row, col);
    return;
  }

  if (rid === 0x00bd) { // MULRK: rw, colFirst, n * (XF + RK), colLast.
    if (len < 18 || (len - 6) % 6 !== 0) fail('invalid MULRK record length');
    const row = u16(read, at);
    const first = u16(read, at + 2);
    const count = (len - 6) / 6;
    const last = u16(read, at + len - 2);
    if (first > 254 || last <= first || last > 255 || last - first + 1 !== count) fail('MULRK column span does not match its records');
    sheet.addCell(row, first, count);
    return;
  }

  if (rid === 0x00be) { // MULBLANK: rw, colFirst, n * XF, colLast.
    if (len < 10 || (len - 6) % 2 !== 0) fail('invalid MULBLANK record length');
    const row = u16(read, at);
    const first = u16(read, at + 2);
    const count = (len - 6) / 2;
    const last = u16(read, at + len - 2);
    if (first > 254 || last <= first || last > 255 || last - first + 1 !== count) fail('MULBLANK column span does not match its records');
    sheet.addCell(row, first, count);
    return;
  }

  if (rid === 0x0208) { // ROW
    if (len !== 16) fail('invalid ROW record length');
    const row = u16(read, at);
    sheet.addRowRecord(row);
    const first = u16(read, at + 2);
    const last = u16(read, at + 4);
    if (first > 255 || last > BIFF_LIMITS.maxColumns || first > last) fail('invalid ROW column bounds');
    if (last > first) sheet.addDimension(row, row + 1, first, last);
    return;
  }

  if (rid === 0x0200) { // DIMENSIONS: BIFF5 uses 16-bit rows; BIFF8 uses 32-bit rows.
    if ((biff8 && len !== 14) || (!biff8 && len !== 10)) fail('invalid DIMENSIONS record length');
    const rowFirst = biff8 ? u32(read, at) : u16(read, at);
    const rowLast = biff8 ? u32(read, at + 4) : u16(read, at + 2);
    const colOffset = biff8 ? 8 : 4;
    const colFirst = u16(read, at + colOffset);
    const colLast = u16(read, at + colOffset + 2);
    sheet.addDimension(rowFirst, rowLast, colFirst, colLast);
    return;
  }

  if (rid === 0x00fd && !biff8) fail('LABELSST is not valid in BIFF5');
  if (rid === 0x0221) { // ARRAY: reference range followed by formula options and token data.
    if (len < 8) fail('invalid ARRAY record length');
    sheet.addFormulaRange(u16(read, at), u16(read, at + 2), read(at + 4, 1)[0], read(at + 5, 1)[0], 'ARRAY');
    return;
  }
  if (rid === 0x04bc) { // SHRFMLA: range reference followed by shared-formula metadata.
    if (len < 8) fail('invalid SHRFMLA record length');
    sheet.addFormulaRange(u16(read, at), u16(read, at + 2), read(at + 4, 1)[0], read(at + 5, 1)[0], 'SHRFMLA');
  }
}

function walkSubstream(
  read: StreamReader,
  size: number,
  start: number,
  sheet: Sheet,
  version: number,
  bofLen: number,
  biff8: boolean,
  budget: WorkbookBudget,
): number {
  if (start + 4 > size || u16(read, start) !== REC_BOF) fail(`sheet offset ${start} does not point at a BOF record`);
  let depth = 0;
  let pos = start;
  const sheetBudget = sheet.dt === 0 ? new SheetBudget(budget, sheet.name, biff8 ? BIFF_LIMITS.maxRows : 16_384) : null;
  for (let n = 0; n < size / 4 + 1; n++) {
    if (pos + 4 > size) fail(`sheet substream at ${start} has no EOF record`);
    const rid = u16(read, pos);
    const len = u16(read, pos + 2);
    if (len > (biff8 ? MAX_RECORD_DATA_BIFF8 : MAX_RECORD_DATA_BIFF5)) fail(`sheet substream at ${start}: record 0x${rid.toString(16)} exceeds the BIFF maximum`);
    if (pos + 4 + len > size) fail(`sheet substream at ${start}: record 0x${rid.toString(16)} overruns the stream`);
    budget.addRecord();
    if (rid === REC_BOF) {
      if (len !== bofLen || pos + 12 > size) fail(`sheet substream at ${start}: BOF record length ${len}`);
      if (u16(read, pos + 4) !== version) fail(`sheet substream at ${start}: BOF version differs from the workbook`);
      if (depth === 0 && u16(read, pos + 6) !== SHEET_BOF[sheet.dt]) fail(`sheet at ${start}: BOF type 0x${u16(read, pos + 6).toString(16)} does not match its BoundSheet type`);
      depth++;
    } else if (rid === REC_EOF) {
      if (len !== 0) fail('EOF record with a body');
      if (--depth === 0) {
        sheetBudget?.finish();
        return pos + 4;
      }
    } else if (depth === 1 && sheetBudget) {
      inspectWorksheetRecord(read, pos + 4, len, rid, biff8, sheetBudget, budget);
    }
    pos += 4 + len;
  }
  return fail('sheet record walk did not terminate');
}

function checkSheets(
  read: StreamReader,
  size: number,
  sheets: Sheet[],
  globalsEnd: number,
  version: number,
  bofLen: number,
  biff8: boolean,
  budget: WorkbookBudget,
): void {
  if (sheets.length === 0) fail('workbook has no BoundSheet record');
  const seen = new Set<number>();
  const ranges: Array<[number, number]> = [];
  for (const sheet of sheets) {
    if (seen.has(sheet.pos)) fail(`two sheets share the offset ${sheet.pos}`);
    seen.add(sheet.pos);
    if (sheet.pos < globalsEnd || sheet.pos >= size) fail(`sheet offset ${sheet.pos} is outside the sheet area of the stream`);
    ranges.push([sheet.pos, walkSubstream(read, size, sheet.pos, sheet, version, bofLen, biff8, budget)]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) fail('sheet substreams overlap');
}

export function checkBiffGlobals(read: StreamReader, size: number): BiffVersion {
  const bad = (d: string): never => { throw new InvalidArchive('malformed legacy XLS container', d); };
  if (size < 12) bad('workbook stream too short for a BOF record');
  const id = u16(read, 0);
  if (id === 0x0009 || id === 0x0209 || id === 0x0409) {
    throw new UnsupportedFile('BIFF2-BIFF4 streams inside a compound file are not supported.');
  }
  if (id !== REC_BOF) bad('workbook stream does not start with a BIFF BOF record');
  const bofLen = u16(read, 2);
  const version = u16(read, 4);
  if (u16(read, 6) !== DT_WORKBOOK_GLOBALS) bad('BOF is not a workbook-globals record');
  if (version !== 0x0600 && version !== 0x0500) bad(`unknown BIFF version 0x${version.toString(16)}`);
  const biff8 = version === 0x0600;
  if (bofLen !== (biff8 ? 16 : 8)) bad(`BOF record length ${bofLen} does not match BIFF version`);
  if (4 + bofLen > size) bad('BOF record overruns the stream');
  const budget = new WorkbookBudget();
  budget.addRecord(); // workbook-globals BOF

  const sheets: Sheet[] = [];
  const names = new Set<string>();
  let previousGlobalRecord: number | null = null;
  let pos = 4 + bofLen;
  for (let n = 0; n < size / 4 + 1; n++) {
    if (pos + 4 > size) bad('workbook-globals substream has no EOF record');
    const rid = u16(read, pos);
    const len = u16(read, pos + 2);
    if (len > (biff8 ? MAX_RECORD_DATA_BIFF8 : MAX_RECORD_DATA_BIFF5)) bad(`record 0x${rid.toString(16)} length ${len} exceeds the BIFF maximum`);
    if (pos + 4 + len > size) bad(`record 0x${rid.toString(16)} overruns the stream`);
    budget.addRecord();
    if (rid === REC_BOF) bad('nested BOF before the globals EOF');
    if (rid === REC_BOUNDSHEET) {
      if (sheets.length >= BIFF_LIMITS.maxSheets) {
        throw new LimitExceeded('A', 'sheets', sheets.length + 1, BIFF_LIMITS.maxSheets);
      }
      sheets.push(readBoundSheet(read, pos + 4, len, biff8, names));
    }
    if (rid === REC_SST) {
      if (!biff8 || len < 8) bad('invalid SST record');
      budget.setSst(u32(read, pos + 4), u32(read, pos + 8));
    }
    if (rid === REC_CONTINUE) {
      if (previousGlobalRecord === null || !CONTINUABLE_GLOBAL_RECORDS.has(previousGlobalRecord)) bad('orphan CONTINUE after a non-continuable workbook-global record');
    } else {
      previousGlobalRecord = rid;
    }
    if (rid === REC_EOF) {
      if (len !== 0) bad('EOF record with a body');
      if (budget.hasLabelSst && !budget.hasSst) bad('LABELSST records exist without SST');
      checkSheets(read, size, sheets, pos + 4, version, bofLen, biff8, budget);
      return biff8 ? 'BIFF8' : 'BIFF5';
    }
    pos += 4 + len;
  }
  return bad('record walk did not terminate');
}
