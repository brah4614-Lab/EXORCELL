// K5: measure legacy XLS CFB/BIFF preflight and SheetJS parse-phase memory.
// Generates BIFF8 workbooks at both the 270k-cell and 1M-dense-slot ceilings and parses them in a worker.
// This is reproducible Linux CI evidence, not a universal memory guarantee.
// Usage: node scripts/k5/sheetjsXlsPhase.ts gen <file> | gen-dense <file> | run <file>
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as XLSX from 'xlsx';
import { validateXls } from '../../src/io/cfb.ts';
import { FILE_LIMITS } from '../../src/io/limits.ts';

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
  // 3906 rows x 256 columns = 999,936 address slots, with 99,841 populated cells.
  // The last cell is deliberately far away; DIMENSIONS and cell extents must both be budgeted.
  const rowCount = 3_906;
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
  throw new Error('Usage: scripts/k5/sheetjsXlsPhase.ts gen <file> | gen-dense <file> | run <file>');
}
