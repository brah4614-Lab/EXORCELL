// K5: measure legacy XLS CFB/BIFF preflight and SheetJS parse-phase memory.
// Generates BIFF8 workbooks at the accepted cell, dense-slot, row-metadata and BIFF-record ceilings.
// This is reproducible RSS evidence (VmHWM on Linux; sampled RSS elsewhere), not a universal memory guarantee.
// Usage: node scripts/k5/sheetjsXlsPhase.ts gen <file> | gen-dense <file> | run <file>
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as XLSX from 'xlsx';
import { validateXls } from '../../src/io/cfb.ts';
import { BIFF_MAX_CELLS, BIFF_MAX_RECORDS } from '../../src/io/biff.ts';
import { BIFF_PREFLIGHT_LIMITS, CFB_PREFLIGHT_LIMITS, FILE_LIMITS } from '../../src/io/limits.ts';
import { biffWorkbook, buildCfbEx } from '../../tests/io/cfbBuilder.ts';

const PREFLIGHT_MAX_CELLS = BIFF_MAX_CELLS;
const PREFLIGHT_MAX_DENSE_SLOTS = BIFF_PREFLIGHT_LIMITS.maxDenseSlots;
const CI_PEAK_OVER_BASE_CEILING_MIB = process.platform === 'linux' ? 384 : 512;
const MIB = 1024 * 1024;
const linuxStatusMiB = (key: string) =>
  Number(readFileSync('/proc/self/status', 'utf8').match(new RegExp('^' + key + ':\\s+(\\d+) kB', 'm'))![1]) / 1024;
const currentRssMiB = () => process.platform === 'linux' ? linuxStatusMiB('VmRSS') : process.memoryUsage().rss / MIB;

if (!isMainThread) {
  const bytes = new Uint8Array(readFileSync(workerData.file));
  parentPort!.postMessage({ kind: 'loaded' });
  parentPort!.once('message', () => {
    if (bytes.length > FILE_LIMITS.maxFileBytes) throw new Error('XLS memory fixture exceeds the application file-size limit');
    const validation = validateXls(bytes);
    if (validation.biff !== 'BIFF8') throw new Error('XLS preflight did not classify the generated workbook as BIFF8');
    const workbook = XLSX.read(bytes.slice(), {
      type: 'array', dense: true, cellFormula: true, cellHTML: false, cellText: false,
      cellDates: false, cellStyles: false, cellNF: false, sheetStubs: false, bookVBA: false,
    });
    const parsedRowMetadata = workbook.SheetNames.reduce((total, name) => {
      const rowInfo = (workbook.Sheets[name] as { '!rows'?: (unknown[] | undefined)[] } | undefined)?.['!rows'];
      return total + (Array.isArray(rowInfo) ? rowInfo.reduce((count, row) => count + (row ? 1 : 0), 0) : 0);
    }, 0);
    const sheet = workbook.Sheets[workbook.SheetNames[0]] as { '!data'?: (unknown[] | undefined)[] };
    const rows = sheet['!data'] ?? [];
    let parsedCells = 0;
    let maxColumns = 0;
    for (const row of rows) if (row) {
      maxColumns = Math.max(maxColumns, row.length);
      for (const cell of row) if (cell) parsedCells++;
    }
    const parsedDenseSlots = rows.length * maxColumns;
    if (parsedCells > PREFLIGHT_MAX_CELLS) throw new Error('SheetJS parsed more cells than the configured BIFF preflight ceiling');
    if (parsedDenseSlots > PREFLIGHT_MAX_DENSE_SLOTS) throw new Error('SheetJS allocated more dense address slots than the configured BIFF preflight ceiling');
    parentPort!.postMessage({
      kind: 'done',
      fileBytes: bytes.length,
      biff: validation.biff,
      parsedRows: rows.length,
      parsedCells,
      parsedDenseSlots,
      parsedRowMetadata,
      configuredMaxCells: PREFLIGHT_MAX_CELLS,
      configuredMaxDenseSlots: PREFLIGHT_MAX_DENSE_SLOTS,
    });
  });
} else if (process.argv[2] === 'gen') {
  // Exactly 65,536 rows x 4 cells = 262,144 cells, matching the built-in PHE replica.
  // This is the supported XLS cell ceiling and exercises the legacy BIFF8 row boundary.
  const rowCount = 65_536;
  const sheet: XLSX.WorkSheet = { '!ref': 'A1:D65536' };
  let cells = 0;
  for (let row = 0; row < rowCount; row++) {
    for (let col = 0; col < 4; col++) {
      sheet[XLSX.utils.encode_cell({ r: row, c: col })] = { t: 'n', v: row * 4 + col + 0.25 };
      cells++;
    }
  }
  if (cells > PREFLIGHT_MAX_CELLS) throw new Error('XLS memory fixture generator exceeded the configured cell ceiling');
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Budget');
  const bytes = new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: 'xls' }) as ArrayBuffer);
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new Error('Generated XLS exceeds the application file-size limit');
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, cells, rows: rowCount }));
} else if (process.argv[2] === 'gen-dense') {
  // 1310 rows x 256 columns = 335,360 address slots, with 99,841 populated cells.
  // The last cell is deliberately far away; DIMENSIONS and cell extents must both be budgeted.
  const rowCount = 1_310;
  const populatedRows = 390;
  const sheet: XLSX.WorkSheet = { '!ref': 'A1:IV1310' };
  let cells = 0;
  for (let row = 0; row < populatedRows; row++) {
    for (let col = 0; col < 256; col++) {
      sheet[XLSX.utils.encode_cell({ r: row, c: col })] = { t: 'n', v: row * 256 + col + 0.25 };
      cells++;
    }
  }
  sheet[XLSX.utils.encode_cell({ r: rowCount - 1, c: 255 })] = { t: 'n', v: rowCount + 0.5 };
  cells++;
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Sparse');
  const bytes = new Uint8Array(XLSX.write(workbook, { type: 'array', bookType: 'xls' }) as ArrayBuffer);
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new Error('Generated XLS dense fixture exceeds the application file-size limit');
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, cells, rows: rowCount, denseSlots: rowCount * 256 }));
} else if (process.argv[2] === 'gen-row-budget') {
  // The exact 335,536 BIFF dense-slot ceiling: five full 65,536-row sheets plus
  // a sixth 7,856-row sheet. Empty ROW records exercise SheetJS row-metadata allocation.
  const sheetCount = 6;
  const rowCounts = Array.from({ length: sheetCount }, (_, i) => i < 5 ? 65_536 : 7_856);
  const rowRecordCount = rowCounts.reduce((sum, count) => sum + count, 0);
  const framingRecordCount = 1 + sheetCount + 1 + 1 + sheetCount * 2;
  const totalRecords = rowRecordCount + framingRecordCount;
  if (rowRecordCount !== 335_536 || totalRecords > 1_000_000) throw new Error('Row-budget fixture is outside the configured BIFF limits');

  const base = biffWorkbook(0x0600, Array.from({ length: sheetCount }, (_, i) => ({ name: 'S' + i })));
  const workbookBytes = new Uint8Array(base.globalsEnd + rowCounts.reduce((sum, count) => sum + 24 + count * 20, 0));
  workbookBytes.set(base.data.subarray(0, base.globalsEnd));
  const view = new DataView(workbookBytes.buffer);
  let offset = base.globalsEnd;
  for (let sheetIndex = 0; sheetIndex < sheetCount; sheetIndex++) {
    view.setUint32(base.bound[sheetIndex] + 4, offset, true);
    workbookBytes.set(base.data.subarray(base.subs[sheetIndex], base.subs[sheetIndex] + 20), offset);
    offset += 20;
    for (let row = 0; row < rowCounts[sheetIndex]; row++) {
      view.setUint16(offset, 0x0208, true);
      view.setUint16(offset + 2, 16, true);
      view.setUint16(offset + 4, row, true);
      view.setUint16(offset + 6, 0, true);
      view.setUint16(offset + 8, 0, true);
      view.setUint16(offset + 10, 255, true);
      offset += 20;
    }
    view.setUint16(offset, 0x000a, true);
    view.setUint16(offset + 2, 0, true);
    offset += 4;
  }
  if (offset !== workbookBytes.length) throw new Error('Row-budget fixture size mismatch');
  const bytes = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookBytes }] }).bytes;
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new Error('Row-budget XLS fixture exceeds the application file-size limit');
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, sheets: sheetCount, rowRecords: rowRecordCount, framingRecords: framingRecordCount, totalRecords, denseSlots: rowRecordCount }));
} else if (process.argv[2] === 'gen-record-flood') {
  // Exact BIFF_MAX_RECORDS boundary: the six minimal workbook/sheet framing records
  // plus unknown records. CI parses this file through preflight and SheetJS and measures RSS.
  const count = BIFF_MAX_RECORDS - 6;
  const base = biffWorkbook(0x0600, [{ name: 'Data' }]).data;
  const records = new Uint8Array(count * 4);
  const view = new DataView(records.buffer);
  for (let i = 0; i < count; i++) view.setUint16(i * 4, 0xffff, true);
  const prefix = base.subarray(0, base.length - 4);
  const workbookBytes = new Uint8Array(prefix.length + records.length + 4);
  workbookBytes.set(prefix);
  workbookBytes.set(records, prefix.length);
  workbookBytes.set(base.subarray(base.length - 4), prefix.length + records.length);
  const bytes = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookBytes }] }).bytes;
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new Error('Record-flood XLS fixture exceeds the application file-size limit');
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, unknownRecords: count, framingRecords: 6, totalRecords: BIFF_MAX_RECORDS }));
} else if (process.argv[2] === 'gen-array-constants') {
  // 1,024 FORMULA records x (1 row x 256 columns) = exactly 262,144 PtgExtraArray elements,
  // the configured pre-SheetJS aggregate ceiling. Each SerNil occupies the BIFF-defined 9 bytes.
  const le16 = (v: number) => [v & 255, (v >>> 8) & 255];
  const rec = (id: number, body: number[]) => [id & 255, (id >>> 8) & 255, body.length & 255, (body.length >>> 8) & 255, ...body];
  const ptg = [0x20, ...new Array(7).fill(0)];
  const nil = [0x00, ...new Array(8).fill(0)];
  const records: number[] = [];
  for (let row = 0; row < 1_024; row++) {
    const extra = [255, 0, 0, ...Array.from({ length: 256 }, () => nil).flat()];
    const body = [
      ...le16(row), ...le16(0), ...le16(15), ...new Array(8).fill(0), 0, 0, ...new Array(4).fill(0),
      ...le16(ptg.length), ...ptg, ...extra,
    ];
    records.push(...rec(0x0006, body));
  }
  const workbookBytes = biffWorkbook(0x0600, [{ name: 'Arrays', records }]).data;
  const bytes = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookBytes }] }).bytes;
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new Error('PtgExtraArray XLS fixture exceeds the application file-size limit');
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, formulas: 1_024, rowsPerArray: 1, columnsPerArray: 256, arrayConstantElements: 262_144 }));
} else if (process.argv[2] === 'gen-externsheet') {
  // 100 EXTERNSHEET records x 1,000 XTI triples = the accepted 100,000-object aggregate ceiling.
  // The internal SUPBOOK (one sheet) makes every triple a structurally valid internal-sheet reference.
  const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
  const rec = (id: number, body: number[]) => [id & 255, (id >>> 8) & 255, body.length & 255, (body.length >>> 8) & 255, ...body];
  const xtiRecords: number[] = [];
  const entries = Array.from({ length: 1_000 }, () => [...le16(0), ...le16(0), ...le16(0)]).flat();
  for (let i = 0; i < 100; i++) xtiRecords.push(...rec(0x0017, [...le16(1_000), ...entries]));
  const internalSupBook = rec(0x01ae, [...le16(1), ...le16(0x0401)]);
  const bytes = buildCfbEx({ streams: [{
    name: 'Workbook',
    data: biffWorkbook(0x0600, [{ name: 'XTI' }], [...internalSupBook, ...xtiRecords]).data,
  }] }).bytes;
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new Error('EXTERNSHEET stress fixture exceeds the application file-size limit');
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, externSheetRecords: 100, xtiEntries: 100_000 }));
} else if (process.argv[2] === 'gen-compobj') {
  // SheetJS looks up !CompObj and parses its length-prefixed metadata after the CFB directory.
  // Use a bounded, valid zero-header stream at the full accepted cap to measure that path end-to-end.
  const compObj = new Uint8Array(CFB_PREFLIGHT_LIMITS.maxCompObjStreamBytes);
  const bytes = buildCfbEx({ streams: [
    { name: 'Workbook', data: biffWorkbook(0x0600, [{ name: 'CompObj' }]).data },
    { name: 'CompObj', data: compObj },
  ] }).bytes;
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new Error('CompObj stress fixture exceeds the application file-size limit');
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, compObjStreamBytes: compObj.length }));
} else if (process.argv[2] === 'gen-xfext') {
  // 50,000 XFExt records x 2 extension properties = both accepted XFExt ceilings.
  // XFExt has R.r=12 in SheetJS 0.20.3: a 12-byte FRT header (rt plus 10 skipped bytes),
  // followed by parse_XFExt's 8-byte fixed header and the extension-property list.
  // Type 0x0E is a two-byte font-scheme scalar parsed into one nested extension tuple.
  const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
  const property = [...le16(0x0e), ...le16(6), ...le16(0)];
  const frtHeader = [...le16(0x087d), ...new Array(10).fill(0)];
  const xfExtHeader = [...le16(0), ...le16(0), ...le16(0), ...le16(2)];
  const payload = [...frtHeader, ...xfExtHeader, ...property, ...property];
  const record = [0x7d, 0x08, payload.length & 255, payload.length >>> 8, ...payload];
  if (payload.length !== 32 || record.length !== 36) throw new Error('XFExt fixture framing is inconsistent with the SheetJS parser');
  const records: number[] = [];
  for (let i = 0; i < BIFF_PREFLIGHT_LIMITS.maxXfExtRecords; i++) records.push(...record);
  const bytes = buildCfbEx({ streams: [{ name: 'Workbook', data: biffWorkbook(0x0600, [{ name: 'XFExt', records }]).data }] }).bytes;
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new Error('XFExt stress fixture exceeds the application file-size limit');
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, xfExtRecords: BIFF_PREFLIGHT_LIMITS.maxXfExtRecords, xfExtProperties: BIFF_PREFLIGHT_LIMITS.maxXfExtRecords * 2 }));
} else if (process.argv[2] === 'gen-combined') {
  // Combined, single-workbook stress case (not a supported product limit): exercise several
  // independent BIFF allocation paths simultaneously while staying inside each individual
  // preflight ceiling and the 25 MiB input-file cap:
  //   262,144 worksheet cells, including 1,024 FORMULA cells with 262,144 PtgExtraArray scalars;
  //   100,000 EXTERNSHEET XTI entries; 50,000 XFExt records / 100,000 extension properties;
  //   a direct-root 1 MiB CompObj stream. The workbook BIFF record count remains below 350,000.
  const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
  const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  const rec = (id: number, body: number[]) => [id & 255, (id >>> 8) & 255, body.length & 255, (body.length >>> 8) & 255, ...body];

  // One internal SUPBOOK and 100 EXTERNSHEET records x 1,000 triples.
  const xtiRecords: number[] = [];
  const xtiEntries = Array.from({ length: 1_000 }, () => [...le16(0), ...le16(0), ...le16(0)]).flat();
  for (let i = 0; i < 100; i++) xtiRecords.push(...rec(0x0017, [...le16(1_000), ...xtiEntries]));
  const internalSupBook = rec(0x01ae, [...le16(1), ...le16(0x0401)]);
  const globalRecords = [...internalSupBook, ...xtiRecords];

  // One BIFF DIMENSIONS record declares the full 65,536 x 4 dense footprint.
  const records: number[] = [...rec(0x0200, [
    ...le32(0), ...le32(65_536), ...le16(0), ...le16(4), ...le16(0),
  ])];

  // 50,000 XFExt records x 2 supported scalar extension properties.
  const property = [...le16(0x0e), ...le16(6), ...le16(0)];
  const frtHeader = [...le16(0x087d), ...new Array(10).fill(0)];
  const xfExtHeader = [...le16(0), ...le16(0), ...le16(0), ...le16(2)];
  const xfExtPayload = [...frtHeader, ...xfExtHeader, ...property, ...property];
  if (xfExtPayload.length !== 32) throw new Error('Combined XFExt fixture framing is inconsistent');
  const xfExtRecord = [0x7d, 0x08, 32, 0, ...xfExtPayload];
  for (let i = 0; i < BIFF_PREFLIGHT_LIMITS.maxXfExtRecords; i++) records.push(...xfExtRecord);

  // Exactly 1,024 FORMULA records, each with a 1 x 256 PtgExtraArray of SerNil values.
  const ptgArray = [0x20, ...new Array(7).fill(0)];
  const nil = [0x00, ...new Array(8).fill(0)];
  for (let row = 0; row < 1_024; row++) {
    const extra = [255, 0, 0, ...Array.from({ length: 256 }, () => nil).flat()];
    const body = [
      ...le16(row), ...le16(0), ...le16(15), ...new Array(8).fill(0),
      0, 0, ...new Array(4).fill(0), ...le16(ptgArray.length), ...ptgArray, ...extra,
    ];
    records.push(...rec(0x0006, body));
  }

  // Fill the remaining 261,120 cells with NUMBER records. Formula cells occupy column A in
  // rows 1–1,024; every other address in the 65,536 x 4 rectangle has one numeric cell.
  const numberBytes = new Uint8Array(8);
  const numberView = new DataView(numberBytes.buffer);
  let numericCells = 0;
  const addNumber = (row: number, col: number): void => {
    numberView.setFloat64(0, row * 4 + col + 0.25, true);
    records.push(
      0x03, 0x02, 14, 0,
      row & 255, (row >>> 8) & 255,
      col & 255, (col >>> 8) & 255,
      0, 0,
      numberBytes[0], numberBytes[1], numberBytes[2], numberBytes[3],
      numberBytes[4], numberBytes[5], numberBytes[6], numberBytes[7],
    );
    numericCells++;
  };
  for (let row = 0; row < 65_536; row++) {
    for (let col = row < 1_024 ? 1 : 0; col < 4; col++) addNumber(row, col);
  }
  if (numericCells !== 261_120) throw new Error(`Combined XLS fixture has ${numericCells} numeric cells, expected 261,120`);
  const totalCells = numericCells + 1_024;
  if (totalCells !== PREFLIGHT_MAX_CELLS) throw new Error(`Combined XLS fixture has ${totalCells} total cells, expected ${PREFLIGHT_MAX_CELLS}`);

  const workbook = biffWorkbook(0x0600, [{ name: 'Combined', records }], globalRecords);
  const compObj = new Uint8Array(CFB_PREFLIGHT_LIMITS.maxCompObjStreamBytes);
  const bytes = buildCfbEx({ streams: [
    { name: 'Workbook', data: workbook.data },
    { name: 'CompObj', data: compObj },
  ] }).bytes;
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new Error(`Combined XLS fixture is ${bytes.length} bytes, above the application file-size limit`);
  // Seven workbook/sheet framing + DIMENSIONS records, one SUPBOOK, 100 EXTERNSHEET,
  // 50,000 XFExt, 1,024 FORMULA and 261,120 NUMBER records.
  const biffRecords = 7 + 1 + 100 + BIFF_PREFLIGHT_LIMITS.maxXfExtRecords + 1_024 + numericCells;
  if (biffRecords > BIFF_MAX_RECORDS) throw new Error(`Combined XLS fixture has ${biffRecords} BIFF records, above ${BIFF_MAX_RECORDS}`);
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({
    file: process.argv[3], fileBytes: bytes.length, workbookStreamBytes: workbook.data.length,
    worksheetCells: totalCells, numericCells, formulaCells: 1_024, arrayConstantElements: 262_144,
    externSheetRecords: 100, externSheetXtiEntries: 100_000,
    xfExtRecords: BIFF_PREFLIGHT_LIMITS.maxXfExtRecords, xfExtProperties: BIFF_PREFLIGHT_LIMITS.maxXfExtProperties,
    compObjStreamBytes: compObj.length, estimatedBiffRecords: biffRecords, configuredBiffRecordLimit: BIFF_MAX_RECORDS,
  }));
} else if (process.argv[2] === 'run-combined') {
  // Combined fixture is evidence only: report the measured peak, but do not treat a missing
  // deployment memory budget as an arbitrary CI pass/fail threshold.
  const worker = new Worker(new URL(import.meta.url), { workerData: { file: process.argv[3] } });
  await new Promise((resolve) => worker.once('message', resolve));
  const base = currentRssMiB();
  let sampledPeak = base;
  const sampler = setInterval(() => { sampledPeak = Math.max(sampledPeak, currentRssMiB()); }, 5);
  worker.postMessage('go');
  let done: Record<string, unknown>;
  try {
    done = await new Promise<Record<string, unknown>>((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
    });
  } finally {
    clearInterval(sampler);
    sampledPeak = Math.max(sampledPeak, currentRssMiB());
  }
  const peak = process.platform === 'linux' ? linuxStatusMiB('VmHWM') : sampledPeak;
  const peakOverBaseMiB = Math.round(peak - base);
  console.log(JSON.stringify({
    fixture: 'combined-single-workbook', baseRssMiB: Math.round(base), peakRssMiB: Math.round(peak),
    peakOverBaseMiB, measurement: process.platform === 'linux' ? 'VmHWM' : 'process.memoryUsage().rss sampled every 5 ms',
    ...done, node: process.version, platform: process.platform,
  }));
  await worker.terminate();
  if (peakOverBaseMiB > 1_024) throw new Error(`Combined XLS parse peak exceeded the emergency 1,024 MiB CI ceiling: ${peakOverBaseMiB} MiB`);
} else if (process.argv[2] === 'run') {
  const worker = new Worker(new URL(import.meta.url), { workerData: { file: process.argv[3] } });
  await new Promise((resolve) => worker.once('message', resolve));
  const base = currentRssMiB();
  let sampledPeak = base;
  const sampler = setInterval(() => { sampledPeak = Math.max(sampledPeak, currentRssMiB()); }, 5);
  worker.postMessage('go');
  let done: Record<string, unknown>;
  try {
    done = await new Promise<Record<string, unknown>>((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
    });
  } finally {
    clearInterval(sampler);
    sampledPeak = Math.max(sampledPeak, currentRssMiB());
  }
  const peak = process.platform === 'linux' ? linuxStatusMiB('VmHWM') : sampledPeak;
  const peakOverBaseMiB = Math.round(peak - base);
  const evidence = {
    baseRssMiB: Math.round(base), peakRssMiB: Math.round(peak), peakOverBaseMiB,
    measurement: process.platform === 'linux' ? 'VmHWM' : 'process.memoryUsage().rss sampled every 5 ms',
    ...done, node: process.version, platform: process.platform,
  };
  console.log(JSON.stringify(evidence));
  await worker.terminate();
  if (peakOverBaseMiB > CI_PEAK_OVER_BASE_CEILING_MIB) {
    throw new Error('XLS preflight + SheetJS parse peak exceeded CI ceiling of ' + CI_PEAK_OVER_BASE_CEILING_MIB + ' MiB');
  }
} else {
  throw new Error('Usage: scripts/k5/sheetjsXlsPhase.ts gen <file> | gen-dense <file> | gen-row-budget <file> | gen-record-flood <file> | gen-array-constants <file> | gen-externsheet <file> | gen-xfext <file> | gen-compobj <file> | gen-combined <file> | run <file> | run-combined <file>');
}
