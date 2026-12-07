// BIFF record-level preflight for legacy XLS. The validator checks the globals and every
// worksheet substream before SheetJS sees the CFB bytes. It counts every BIFF record, cell,
// row extent and declared range; the parser never allocates a workbook-sized grid itself.
import { BiffFormulaText, FORMULA_TEXT_RECORDS, FORMULA_TEXT_UNCONTINUED } from './biffFormulaText.ts';
import { BIFF_PREFLIGHT_LIMITS, FILE_LIMITS, InvalidArchive, LimitExceeded, UnsupportedFile } from './limits.ts';

export const BIFF_MAX_RECORDS = BIFF_PREFLIGHT_LIMITS.maxRecords;
export const BIFF_MAX_CELLS = BIFF_PREFLIGHT_LIMITS.maxCells;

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
// Every record id SheetJS 0.20.3 turns into a cell (parse_workbook/addcell), including the BIFF2-4
// ids (0x0002-0x0005, 0x0206, 0x0406) that it also honours inside BIFF5/BIFF8 streams. Leaving those
// out let 300,000 cells bypass the cell and dense-slot budgets (+398 MiB).
const CELL_RECORDS = new Set([
  0x0201, 0x0203, 0x0204, 0x0205, 0x0006, 0x027e, 0x00fd, 0x00d6,
  0x0002, 0x0003, 0x0004, 0x0005, 0x0206, 0x0406,
]);
const FORMULA_RECORDS = new Set([0x0006, 0x0206, 0x0406]);
const ARRAY_RECORDS = new Set([0x0021, 0x0221]);
const REC_MERGECELLS = 0x00e5;
const REC_PALETTE = 0x0092;
const REC_CLRTCLIENT = 0x105c;
const REC_HLINK = 0x01b8;
const REC_HLINKTOOLTIP = 0x0800;
const REC_SHRFMLA = 0x04bc;
/**
 * Record ids that SheetJS's slurp() appends to the preceding record's payload (CONTINUE_RT),
 * including ContinueBigName (0x043C), which it appends after any record.
 */
const CONTINUE_RECORDS = new Set([0x003c, 0x043c, 0x0812, 0x0875, 0x087f]);
/**
 * Records whose size, counts or cells this preflight derives from the record's own length.
 * SheetJS merges any following CONTINUE records into the payload it parses, so a continued
 * record would be measured here on one length and parsed there on another (a MULRK whose
 * cells continued into CONTINUE records produced 2.6 million cells, +1,089 MiB). Excel never
 * continues these records; a continuation after one is rejected.
 */
const LENGTH_CHECKED_RECORDS = new Set([
  ...CELL_RECORDS, 0x00bd, 0x00be, 0x0208, 0x0200, ...ARRAY_RECORDS, REC_SHRFMLA, 0x001c,
  REC_MERGECELLS, REC_PALETTE, REC_CLRTCLIENT, REC_HLINK, REC_HLINKTOOLTIP,
  ...FORMULA_TEXT_UNCONTINUED, // NAME, EXTERNNAME, EXTERNSHEET: read by the formula-text model
]);

const BIFF_LIMITS = Object.freeze({
  maxRecords: BIFF_MAX_RECORDS,
  maxCells: BIFF_MAX_CELLS,
  // Bound worksheet row/array metadata as well as cell-driven grids. The cell cap equals the
  // built-in PHE XLS replica's footprint (65,536 rows x 4 columns = 262,144 cells); the dense-slot
  // cap admits that replica's row metadata. See docs/k5-security-evidence.md for the measurements.
  maxDenseSlots: BIFF_PREFLIGHT_LIMITS.maxDenseSlots,
  maxSharedStrings: BIFF_PREFLIGHT_LIMITS.maxSharedStrings,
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
  hyperlinkCells = 0;
  mergeRanges = 0;
  formulaBytes = 0;
  xfExtRecords = 0;
  xfExtProperties = 0;

  /** Formula token bytes SheetJS will stringify: own tokens plus every shared formula per dependent cell. */
  addFormulaBytes(delta: number): void {
    this.formulaBytes += delta;
    if (this.formulaBytes > BIFF_PREFLIGHT_LIMITS.maxFormulaBytes) {
      throw new LimitExceeded('A', 'biff-formula-bytes', this.formulaBytes, BIFF_PREFLIGHT_LIMITS.maxFormulaBytes);
    }
  }

  addHyperlinkCells(cells: number): void {
    this.hyperlinkCells += cells;
    if (this.hyperlinkCells > BIFF_PREFLIGHT_LIMITS.maxHyperlinkCells) {
      throw new LimitExceeded('A', 'biff-hyperlink-cells', this.hyperlinkCells, BIFF_PREFLIGHT_LIMITS.maxHyperlinkCells);
    }
  }

  addMergeRanges(count: number): void {
    this.mergeRanges += count;
    if (this.mergeRanges > BIFF_PREFLIGHT_LIMITS.maxMergeRanges) {
      throw new LimitExceeded('A', 'biff-merge-ranges', this.mergeRanges, BIFF_PREFLIGHT_LIMITS.maxMergeRanges);
    }
  }

  addXfExt(properties: number): void {
    this.xfExtRecords++;
    if (this.xfExtRecords > BIFF_PREFLIGHT_LIMITS.maxXfExtRecords) {
      throw new LimitExceeded('A', 'biff-xfext-records', this.xfExtRecords, BIFF_PREFLIGHT_LIMITS.maxXfExtRecords);
    }
    this.xfExtProperties += properties;
    if (this.xfExtProperties > BIFF_PREFLIGHT_LIMITS.maxXfExtProperties) {
      throw new LimitExceeded('A', 'biff-xfext-properties', this.xfExtProperties, BIFF_PREFLIGHT_LIMITS.maxXfExtProperties);
    }
  }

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

  /** Chart substreams repeat cached-value cells (SheetJS shifts duplicates); budget them without the duplicate rule. */
  addLooseCell(row: number, column: number, count = 1): void {
    this.checkRow(row);
    if (count < 1 || column < 0 || column + count > BIFF_LIMITS.maxColumns) {
      fail(`${this.name}: cell range at row ${row}, column ${column} with count ${count} exceeds BIFF bounds`);
    }
    this.workbook.addCells(count);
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
  if (rid === 0x001c) { // NOTE: SheetJS creates (or reuses) the cell it annotates.
    if (len < 6) fail('invalid NOTE record length');
    sheet.addLooseCell(u16(read, at), u16(read, at + 2));
    return;
  }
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
    // BIFF8's defined payload is 14 bytes and BIFF5's is 10. SheetJS reads those
    // leading fields and skips the remainder; legacy POI/Excel samples append reserved
    // bytes, so require the complete standard prefix rather than an exact record length.
    if (len < (biff8 ? 14 : 10)) fail('invalid DIMENSIONS record length');
    const rowFirst = biff8 ? u32(read, at) : u16(read, at);
    const rowLast = biff8 ? u32(read, at + 4) : u16(read, at + 2);
    const colOffset = biff8 ? 8 : 4;
    const colFirst = u16(read, at + colOffset);
    const colLast = u16(read, at + colOffset + 2);
    sheet.addDimension(rowFirst, rowLast, colFirst, colLast);
    return;
  }

  if (rid === 0x00fd && !biff8) fail('LABELSST is not valid in BIFF5');
  if (ARRAY_RECORDS.has(rid)) { // ARRAY: reference range followed by formula options and token data.
    if (len < 8) fail('invalid ARRAY record length');
    sheet.addFormulaRange(u16(read, at), u16(read, at + 2), read(at + 4, 1)[0], read(at + 5, 1)[0], 'ARRAY');
    return;
  }
  if (rid === 0x04bc) { // SHRFMLA: range reference followed by shared-formula metadata.
    if (len < 8) fail('invalid SHRFMLA record length');
    sheet.addFormulaRange(u16(read, at), u16(read, at + 2), read(at + 4, 1)[0], read(at + 5, 1)[0], 'SHRFMLA');
  }
}

function inspectChartCell(read: StreamReader, at: number, len: number, rid: number, sheet: SheetBudget): void {
  if (CELL_RECORDS.has(rid)) {
    if (len < 6) fail('cell record is shorter than its row/column/XF header');
    sheet.addLooseCell(u16(read, at), u16(read, at + 2));
  } else if (rid === 0x00bd || rid === 0x00be) {
    if (len < 6) fail('invalid MULRK/MULBLANK record length');
    const first = u16(read, at + 2); const last = u16(read, at + len - 2);
    if (last < first) fail('MULRK/MULBLANK column span');
    sheet.addLooseCell(u16(read, at), first, last - first + 1);
  }
}

/** Per-substream counters for SheetJS work that grows with the product of two record counts. */
class SubstreamWork {
  arrays = 0;
  formulas = 0;
  /** Token bytes of FORMULA/ARRAY/SHRFMLA records (upper bound: the record payload after the fixed header). */
  ownFormulaBytes = 0;
  /** FORMULA records whose formula starts with PtgExp: SheetJS stringifies the shared formula for each. */
  sharedReferences = 0;
  longestSharedFormula = 0;
  private contributed = 0;
  private readonly budget: WorkbookBudget;
  constructor(budget: WorkbookBudget) { this.budget = budget; }

  add(rid: number, read: StreamReader, at: number, len: number): void {
    if (ARRAY_RECORDS.has(rid)) {
      this.arrays++;
      this.ownFormulaBytes += Math.max(0, len - 14);
    } else if (FORMULA_RECORDS.has(rid)) {
      this.formulas++;
      this.ownFormulaBytes += Math.max(0, len - 22);
      if (len > 22 && read(at + 22, 1)[0] === 0x01) this.sharedReferences++;
    } else if (rid === REC_SHRFMLA) {
      this.longestSharedFormula = Math.max(this.longestSharedFormula, Math.max(0, len - 10));
      this.ownFormulaBytes += Math.max(0, len - 10);
    } else {
      return;
    }
    const work = this.arrays * this.formulas;
    if (work > BIFF_PREFLIGHT_LIMITS.maxArrayFormulaScan) {
      throw new LimitExceeded('A', 'biff-array-formula-scan', work, BIFF_PREFLIGHT_LIMITS.maxArrayFormulaScan);
    }
    const contribution = this.ownFormulaBytes + this.sharedReferences * this.longestSharedFormula;
    this.budget.addFormulaBytes(contribution - this.contributed);
    this.contributed = contribution;
  }
}

/**
 * Records SheetJS 0.20.3 processes wherever they occur (globals, worksheet, chart or nested
 * substreams) and whose counts or ranges drive its loops without being bounded by the record
 * length. Each was reproduced against SheetJS 0.20.3 (docs/k5-security-evidence.md):
 *  - MERGEDCELLS: cmcs Ref8U ranges are read even past the record (3 KB -> 1.5 GB);
 *  - PALETTE / CLRTCLIENT: ccv colours are read even past the record (100 records -> ~100 MiB);
 *  - HLINK / HLinkTooltip: every cell of the range is visited (one record -> 28 s);
 *  - ARRAY x FORMULA: each formula cell scans every array formula of the substream (quadratic).
 */
function inspectAnyRecord(read: StreamReader, at: number, len: number, rid: number, maxRows: number, budget: WorkbookBudget, work: SubstreamWork): void {
  work.add(rid, read, at, len);
  if (rid === 0x087d) {
    // XFExt is an FRT record with R.r=12 in SheetJS 0.20.3: it consumes the two-byte
    // rt marker plus ten FRT header bytes, then parse_XFExt() consumes its eight-byte payload header.
    if (len < 20) fail('XFExt record is shorter than its FRT and parser headers');
    const rt = u16(read, at);
    if (rt !== rid && (((rt & 0xff) << 8) | (rt >>> 8)) !== rid) fail(`XFExt FRT marker 0x${rt.toString(16)} does not match record type`);
    const declared = u16(read, at + 18);
    let p = at + 20;
    const end = at + len;
    for (let i = 0; i < declared; i++) {
      if (p + 4 > end) fail(`XFExt declares ${declared} extension properties but the record ends before property ${i + 1}`);
      const type = u16(read, p);
      const cb = u16(read, p + 2);
      if (cb < 4 || p + cb > end) fail(`XFExt property ${i + 1} has invalid size ${cb}`);
      if (![0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0d, 0x0e, 0x0f].includes(type)) {
        fail(`XFExt has unsupported extension property type 0x${type.toString(16)}`);
      }
      const payload = cb - 4;
      if ([0x04, 0x05, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0d].includes(type) && payload !== 16) {
        fail(`XFExt colour property 0x${type.toString(16)} has invalid size ${payload}`);
      }
      if ((type === 0x0e || type === 0x0f) && payload !== 1 && payload !== 2) {
        fail(`XFExt property 0x${type.toString(16)} has invalid scalar size ${payload}`);
      }
      p += cb;
    }
    if (p !== end) fail(`XFExt has ${end - p} trailing bytes after ${declared} extension properties`);
    budget.addXfExt(declared);
  }
  if (rid === REC_MERGECELLS) {
    if (len < 2) fail('invalid MERGEDCELLS record length');
    const count = u16(read, at);
    if (len !== 2 + 8 * count) fail(`MERGEDCELLS declares ${count} ranges but holds ${Math.floor((len - 2) / 8)}`);
    for (let i = 0; i < count; i++) ref8(read, at + 2 + i * 8, maxRows, 'MERGEDCELLS');
    budget.addMergeRanges(count);
    return;
  }
  if (rid === REC_PALETTE || rid === REC_CLRTCLIENT) {
    if (len < 2) fail('invalid colour table record length');
    const count = u16(read, at);
    if (len !== 2 + 4 * count || count > 56) fail(`colour table record 0x${rid.toString(16)} declares ${count} colours in ${len} bytes`);
    return;
  }
  if (rid === REC_HLINK || rid === REC_HLINKTOOLTIP) {
    const base = rid === REC_HLINK ? 0 : 2;
    if (len < base + 8) fail(`invalid ${rid === REC_HLINK ? 'HLINK' : 'HLinkTooltip'} record length`);
    budget.addHyperlinkCells(ref8(read, at + base, maxRows, rid === REC_HLINK ? 'HLINK' : 'HLinkTooltip'));
  }
}

/** Ref8U (rwFirst, rwLast, colFirst, colLast): must lie inside the sheet grid; returns its cell count. */
function ref8(read: StreamReader, at: number, maxRows: number, record: string): number {
  const r1 = u16(read, at); const r2 = u16(read, at + 2); const c1 = u16(read, at + 4); const c2 = u16(read, at + 6);
  if (r1 > r2 || r2 >= maxRows || c1 > c2 || c2 >= BIFF_LIMITS.maxColumns) fail(`invalid ${record} range rows ${r1}-${r2}, columns ${c1}-${c2}`);
  return (r2 - r1 + 1) * (c2 - c1 + 1);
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
  text: BiffFormulaText,
): number {
  if (start + 4 > size || u16(read, start) !== REC_BOF) fail(`sheet offset ${start} does not point at a BOF record`);
  text.substream(); // SheetJS starts a new arrayf at each top-level BOF
  let depth = 0;
  let pos = start;
  const maxRows = biff8 ? BIFF_LIMITS.maxRows : 16_384;
  const sheetBudget = sheet.dt === 0 ? new SheetBudget(budget, sheet.name, maxRows) : null;
  // Chart sheets carry cached-value cells that SheetJS also materializes: budget them too.
  const chartBudget = sheet.dt === 2 ? new SheetBudget(budget, sheet.name, maxRows) : null;
  const work = new SubstreamWork(budget);
  let owner = -1; // the record SheetJS would append a CONTINUE to
  let continueRun = 0;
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
        chartBudget?.finish();
        return pos + 4;
      }
    } else if (CONTINUE_RECORDS.has(rid)) {
      if (LENGTH_CHECKED_RECORDS.has(owner)) fail(`sheet substream at ${start}: CONTINUE record after record 0x${owner.toString(16)}`);
      text.continued(owner, rid, () => read(pos + 4, len));
      continueRun += len;
      if (continueRun > BIFF_PREFLIGHT_LIMITS.maxContinueRunBytesSheet) {
        throw new LimitExceeded('A', 'biff-continue-run', continueRun, BIFF_PREFLIGHT_LIMITS.maxContinueRunBytesSheet);
      }
    } else {
      inspectAnyRecord(read, pos + 4, len, rid, maxRows, budget, work);
      if (FORMULA_TEXT_RECORDS.has(rid)) text.record(rid, read(pos + 4, len));
      if (depth === 1 && sheetBudget) inspectWorksheetRecord(read, pos + 4, len, rid, biff8, sheetBudget, budget);
      if (depth === 1 && chartBudget) inspectChartCell(read, pos + 4, len, rid, chartBudget);
    }
    if (!CONTINUE_RECORDS.has(rid)) { owner = rid; continueRun = 0; }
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
  text: BiffFormulaText,
): void {
  if (sheets.length === 0) fail('workbook has no BoundSheet record');
  const seen = new Set<number>();
  const ranges: Array<[number, number]> = [];
  // SheetJS reads the stream front to back: walk the substreams in stream order (shared formulas
  // and names are workbook-wide and order-dependent).
  for (const sheet of [...sheets].sort((a, b) => a.pos - b.pos)) {
    if (seen.has(sheet.pos)) fail(`two sheets share the offset ${sheet.pos}`);
    seen.add(sheet.pos);
    if (sheet.pos < globalsEnd || sheet.pos >= size) fail(`sheet offset ${sheet.pos} is outside the sheet area of the stream`);
    ranges.push([sheet.pos, walkSubstream(read, size, sheet.pos, sheet, version, bofLen, biff8, budget, text)]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) fail('sheet substreams overlap');
  // SheetJS also parses every record no BoundSheet points at (a gap, or data after the last
  // substream): records there were invisible to every budget here (reproduced: a 20-level shared
  // formula chain hidden in a gap took 1.0 s). The substreams must tile the stream; only zero
  // padding (SheetJS reads it as empty 0x0000 records) may follow the last one.
  if (ranges[0][0] !== globalsEnd) fail('bytes between the workbook globals and the first sheet substream');
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] !== ranges[i - 1][1]) fail('bytes between sheet substreams');
  const tail = ranges[ranges.length - 1][1];
  for (let at = tail; at < size; at += 65536) {
    const chunk = read(at, Math.min(65536, size - at));
    if (chunk.some((b) => b !== 0)) fail('non-zero data after the last sheet substream');
  }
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
  // Most BIFF8 files use a 16-byte BOF body. Older valid BIFF8 workbooks (including
  // Apache POI's bug_42794.xls) use the 8-byte BIFF5-shaped BOF body; SheetJS reads
  // the common version/type prefix in either form. Sheet substreams must match this
  // workbook-level form exactly (walkSubstream receives bofLen).
  if (biff8 ? (bofLen !== 8 && bofLen !== 16) : bofLen !== 8) {
    bad(`BOF record length ${bofLen} does not match BIFF version`);
  }
  if (4 + bofLen > size) bad('BOF record overruns the stream');
  const budget = new WorkbookBudget();
  budget.addRecord(); // workbook-globals BOF

  const sheets: Sheet[] = [];
  const names = new Set<string>();
  const globalsWork = new SubstreamWork(budget);
  const text = new BiffFormulaText(biff8);
  let globalsContinueRun = 0;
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
    if (CELL_RECORDS.has(rid) || rid === 0x00bd || rid === 0x00be || rid === 0x001c) bad(`cell record 0x${rid.toString(16)} in the workbook globals`);
    inspectAnyRecord(read, pos + 4, len, rid, biff8 ? BIFF_LIMITS.maxRows : 16_384, budget, globalsWork);
    if (FORMULA_TEXT_RECORDS.has(rid)) text.record(rid, read(pos + 4, len));
    if (CONTINUE_RECORDS.has(rid) && previousGlobalRecord !== null) text.continued(previousGlobalRecord, rid, () => read(pos + 4, len));
    if (rid === REC_BOUNDSHEET) {
      if (sheets.length >= BIFF_LIMITS.maxSheets) {
        throw new LimitExceeded('A', 'sheets', sheets.length + 1, BIFF_LIMITS.maxSheets);
      }
      const sheet = readBoundSheet(read, pos + 4, len, biff8, names);
      text.sheetName(sheet.name);
      sheets.push(sheet);
    }
    if (rid === REC_SST) {
      if (!biff8 || len < 8) bad('invalid SST record');
      budget.setSst(u32(read, pos + 4), u32(read, pos + 8));
    }
    if (CONTINUE_RECORDS.has(rid)) {
      globalsContinueRun += len;
      if (globalsContinueRun > BIFF_PREFLIGHT_LIMITS.maxContinueRunBytesGlobals) {
        throw new LimitExceeded('A', 'biff-continue-run', globalsContinueRun, BIFF_PREFLIGHT_LIMITS.maxContinueRunBytesGlobals);
      }
    } else {
      globalsContinueRun = 0;
    }
    if (rid === REC_CONTINUE) {
      if (previousGlobalRecord === null || !CONTINUABLE_GLOBAL_RECORDS.has(previousGlobalRecord)) bad('orphan CONTINUE after a non-continuable workbook-global record');
    } else if (CONTINUE_RECORDS.has(rid)) {
      if (previousGlobalRecord !== null && LENGTH_CHECKED_RECORDS.has(previousGlobalRecord)) bad(`CONTINUE record after record 0x${previousGlobalRecord.toString(16)}`);
    } else {
      previousGlobalRecord = rid;
    }
    if (rid === REC_EOF) {
      if (len !== 0) bad('EOF record with a body');
      if (budget.hasLabelSst && !budget.hasSst) bad('LABELSST records exist without SST');
      checkSheets(read, size, sheets, pos + 4, version, bofLen, biff8, budget, text);
      return biff8 ? 'BIFF8' : 'BIFF5';
    }
    pos += 4 + len;
  }
  return bad('record walk did not terminate');
}
