// K5: measure SheetJS parse-phase memory at EXORCELL's pre-SheetJS worksheet limits.
// Generates a synthetic XLSX at 99,960 cell elements and a dense address footprint near 1M.
// Runs Stage A first, then parses a defensive byte copy in a worker thread, reporting VmHWM.
// This is a reproducible CI measurement, not a universal memory guarantee for every browser/OS.
// Usage: node scripts/k5/sheetjsPhase.ts gen <file> | node scripts/k5/sheetjsPhase.ts run <file>
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as XLSX from 'xlsx';
import { stageA } from '../../src/io/guards.ts';
import { classifyXlsx } from '../../src/io/fileType.ts';

const status = (key: string) => Number(readFileSync('/proc/self/status', 'utf8').match(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm'))![1]) / 1024;
const PREFLIGHT_MAX_CELLS = 100_000;
const PREFLIGHT_MAX_DENSE_SLOTS = 1_000_000;
const CI_PEAK_OVER_BASE_CEILING_MIB = 384;

if (!isMainThread) {
  const bytes = new Uint8Array(readFileSync(workerData.file));
  parentPort!.postMessage({ kind: 'loaded' });
  parentPort!.once('message', async () => {
    const a = await stageA(bytes);
    classifyXlsx(a);
    const worksheetBudgets = [...a.worksheetBudgets.values()];
    const preflightCells = worksheetBudgets.reduce((sum, value) => sum + value.cellElements, 0);
    const denseSlots = worksheetBudgets.reduce((sum, value) => sum + value.denseSlots, 0);
    if (preflightCells > PREFLIGHT_MAX_CELLS || denseSlots > PREFLIGHT_MAX_DENSE_SLOTS) {
      throw new Error(`preflight allowed an over-budget workbook: cells=${preflightCells}, denseSlots=${denseSlots}`);
    }
    const sheetJsBytes = bytes.slice();
    const wb = XLSX.read(sheetJsBytes, {
      type: 'array', dense: true, cellFormula: true, cellHTML: false, cellText: false,
      cellDates: false, cellStyles: false, cellNF: false, sheetStubs: false, bookVBA: false,
    });
    const rows = (wb.Sheets[wb.SheetNames[0]] as { '!data'?: unknown[] })['!data']?.length;
    parentPort!.postMessage({ kind: 'done', expandedBytes: a.actualTotalBytes, preflightCells, denseSlots, rows });
  });
} else if (process.argv[2] === 'gen') {
  // 60 rows × 1,666 ordinary cells + one XFD cell per row = 99,? elements,
  // and almost 1M dense slots. Keep well within worksheet and total XML byte limits.
  const rows = 60;
  const ordinaryColumns = 1665;
  const sheet: XLSX.WorkSheet = { '!ref': 'A1:XFD60' };
  let cells = 0;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < ordinaryColumns; col++) {
      sheet[XLSX.utils.encode_cell({ r, c: col })] = { t: 'n', v: r * ordinaryColumns + col + 0.5 };
      cells++;
    }
    sheet[XLSX.utils.encode_cell({ r, c: 16383 })] = { t: 'n', v: r + 0.25 };
    cells++;
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'S');
  const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer);
  writeFileSync(process.argv[3], bytes);
  console.log(`wrote ${process.argv[3]} ${statSync(process.argv[3]).size} bytes, ${cells} cells, ${rows} rows, dense footprint near 1M slots`);
} else if (process.argv[2] === 'run') {
  const w = new Worker(new URL(import.meta.url), { workerData: { file: process.argv[3] } });
  await new Promise((resolve) => w.once('message', resolve));
  const base = status('VmRSS');
  w.postMessage('go');
  const done = await new Promise<Record<string, unknown>>((resolve, reject) => {
    w.once('message', resolve);
    w.once('error', reject);
  });
  const peak = status('VmHWM');
  const peakOverBaseMiB = Math.round(peak - base);
  const evidence = { baseRssMiB: Math.round(base), peakRssMiB: Math.round(peak), peakOverBaseMiB, ...done, node: process.version };
  console.log(JSON.stringify(evidence));
  await w.terminate();
  if (peakOverBaseMiB > CI_PEAK_OVER_BASE_CEILING_MIB) {
    throw new Error(`SheetJS parse-phase peak exceeded CI ceiling of ${CI_PEAK_OVER_BASE_CEILING_MIB} MiB`);
  }
} else {
  throw new Error('Usage: scripts/k5/sheetjsPhase.ts gen <file> | run <file>');
}
