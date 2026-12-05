// K5: measure legacy XLS CFB/BIFF preflight and SheetJS parse-phase memory.
// Generates BIFF8 workbooks at both the 270k-cell and 1M-dense-slot ceilings and parses them in a worker.
// This is reproducible Linux CI evidence, not a universal memory guarantee.
// Usage: node scripts/k5/sheetjsXlsPhase.ts gen <file> | gen-dense <file> | run <file>
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as XLSX from 'xlsx';
import { validateXls } from '../../src/io/cfb.ts';
import { FILE_LIMITS } from '../../src/io/limits.ts';
import { biffWorkbook, buildCfbEx } from '../../tests/io/cfbBuilder.ts';

const PREFLIGHT_MAX_CELLS = 270_000;
const PREFLIGHT_MAX_DENSE_SLOTS = 1_000_000;
const CI_PEAK_OVER_BASE_CEILING_MIB = 384;
const status = (key: string) =>
  Number(readFileSync('/proc/self/status', 'utf8').match(new RegExp('^' + key + ':\\s+(\\d+) kB', 'm'))![1]) / 1024;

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
  // 65,536 rows x 4 cells, plus a 5th cell in 7,608 rows = 269,752 cells.
  // It stays below the 1M dense-slot ceiling and exercises the old XLS row boundary.
  const rowCount = 65_536;
  const extraRows = 7_608;
  const sheet: XLSX.WorkSheet = { '!ref': 'A1:E65536' };
  let cells = 0;
  for (let row = 0; row < rowCount; row++) {
    for (let col = 0; col < 4; col++) {
      sheet[XLSX.utils.encode_cell({ r: row, c: col })] = { t: 'n', v: row * 4 + col + 0.25 };
      cells++;
    }
    if (row < extraRows) {
      sheet[XLSX.utils.encode_cell({ r: row, c: 4 })] = { t: 'n', v: row + 0.5 };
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
  // 1280 rows x 256 columns = 327,680 address slots, with 99,841 populated cells.
  // The last cell is deliberately far away; DIMENSIONS and cell extents must both be budgeted.
  const rowCount = 1_280;
  const populatedRows = 390;
  const sheet: XLSX.WorkSheet = { '!ref': 'A1:IV3906' };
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
  // 16 worksheets, 999,949 ROW records plus 51 BOF/BoundSheet/filler/EOF records
  // = exactly 1,000,000 BIFF records. Rows are empty but have a valid height, forcing
  // SheetJS to materialize row metadata without allocating cell data.
  const sheetCount = 16;
  const baseRowsPerSheet = 62_496;
  const extraRowsOnFirstSheets = 13;
  const rowCounts = Array.from({ length: sheetCount }, (_, i) => baseRowsPerSheet + (i < extraRowsOnFirstSheets ? 1 : 0));
  const rowRecordCount = rowCounts.reduce((sum, count) => sum + count, 0);
  const framingRecordCount = 1 + sheetCount + 1 + 1 + sheetCount * 2;
  const totalRecords = rowRecordCount + framingRecordCount;
  if (totalRecords !== 1_000_000) throw new Error('Row-budget fixture must contain exactly one million BIFF records');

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
      view.setUint16(offset, 0x0208, true);       // ROW
      view.setUint16(offset + 2, 16, true);       // 16-byte payload
      view.setUint16(offset + 4, row, true);      // rw
      view.setUint16(offset + 6, 0, true);        // colMic
      view.setUint16(offset + 8, 0, true);        // colMac == colMic: empty row
      view.setUint16(offset + 10, 255, true);     // miyRw: valid row height
      // Reserved and formatting bytes remain zero.
      offset += 20;
    }
    view.setUint16(offset, 0x000a, true);         // EOF
    view.setUint16(offset + 2, 0, true);
    offset += 4;
  }
  if (offset !== workbookBytes.length) throw new Error('Row-budget fixture size mismatch');
  const bytes = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookBytes }] }).bytes;
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new Error('Row-budget XLS fixture exceeds the application file-size limit');
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, sheets: sheetCount, rowRecords: rowRecordCount, framingRecords: framingRecordCount, totalRecords, denseSlots: rowRecordCount }));
} else if (process.argv[2] === 'gen-row-budget') {
  // The exact 327,680 BIFF dense-slot ceiling: five sheets with 65,536 empty ROW records each.
  // This exercises SheetJS row-metadata allocation at the accepted upper boundary.
  const sheetCount = 5;
  const rowsPerSheet = 65_536;
  const rowCounts = Array.from({ length: sheetCount }, () => rowsPerSheet);
  const rowRecordCount = rowCounts.reduce((sum, count) => sum + count, 0);
  const framingRecordCount = 1 + sheetCount + 1 + 1 + sheetCount * 2;
  const totalRecords = rowRecordCount + framingRecordCount;
  if (rowRecordCount !== 327_680 || totalRecords > 1_000_000) throw new Error('Row-budget fixture is outside the configured BIFF limits');

  const base = biffWorkbook(0x0600, Array.from({ length: sheetCount }, (_, i) => ({ name: 'S' + i })));
  const workbookBytes = new Uint8Array(base.globalsEnd + rowCounts.reduce((sum, count) => sum + 24 + count * 20, 0));
  workbookBytes.set(base.data.subarray(0, base.globalsEnd));
  const view = new DataView(workbookBytes.buffer);
  let offset = base.globalsEnd;
  for (let sheetIndex = 0; sheetIndex < sheetCount; sheetIndex++) {
    view.setUint32(base.bound[sheetIndex] + 4, offset, true);
    workbookBytes.set(base.data.subarray(base.subs[sheetIndex], base.subs[sheetIndex] + 20), offset);
    offset += 20;
    for (let row = 0; row < rowsPerSheet; row++) {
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
  // 999,994 zero-length unknown records plus six framing records = the 1,000,000 record cap.
  // The memory probe verifies that SheetJS does not turn record framing into excessive allocations.
  const count = 999_994;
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
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, unknownRecords: count, framingRecords: 6, totalRecords: 1_000_000 }));
} else if (process.argv[2] === 'run') {
  const worker = new Worker(new URL(import.meta.url), { workerData: { file: process.argv[3] } });
  await new Promise((resolve) => worker.once('message', resolve));
  const base = status('VmRSS');
  worker.postMessage('go');
  const done = await new Promise<Record<string, unknown>>((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  const peak = status('VmHWM');
  const peakOverBaseMiB = Math.round(peak - base);
  const evidence = { baseRssMiB: Math.round(base), peakRssMiB: Math.round(peak), peakOverBaseMiB, ...done, node: process.version };
  console.log(JSON.stringify(evidence));
  await worker.terminate();
  if (peakOverBaseMiB > CI_PEAK_OVER_BASE_CEILING_MIB) {
    throw new Error('XLS preflight + SheetJS parse peak exceeded CI ceiling of ' + CI_PEAK_OVER_BASE_CEILING_MIB + ' MiB');
  }
} else {
  throw new Error('Usage: scripts/k5/sheetjsXlsPhase.ts gen <file> | gen-dense <file> | gen-row-budget <file> | gen-record-flood <file> | run <file>');
}
