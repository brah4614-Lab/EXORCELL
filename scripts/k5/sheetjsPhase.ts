// K5: how much memory does the SheetJS parse phase (AFTER Stage A) need for a package at the
// 2,000,000 non-empty-cell Stage-B limit? Generates a SheetJS-written XLSX, then reads it in a
// fresh worker_thread and reports the process peak RSS (VmHWM).
// Usage: node scripts/k5/sheetjsPhase.ts gen <file> | node scripts/k5/sheetjsPhase.ts run <file>
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as XLSX from 'xlsx';
import { stageA } from '../../src/io/guards.ts';
import { classifyXlsx } from '../../src/io/fileType.ts';

const status = (key: string) => Number(readFileSync('/proc/self/status', 'utf8').match(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm'))![1]) / 1024;

if (!isMainThread) {
  const bytes = new Uint8Array(readFileSync(workerData.file));
  parentPort!.postMessage({ kind: 'loaded' });
  parentPort!.once('message', async () => {
    const a = await stageA(bytes); classifyXlsx(a);
    const stageAms = a.actualTotalBytes;
    const wb = XLSX.read(bytes, { type: 'array', dense: true, cellFormula: true, cellHTML: false, cellText: false, cellDates: false, cellStyles: false, cellNF: false, sheetStubs: false, bookVBA: false });
    const rows = (wb.Sheets[wb.SheetNames[0]] as { '!data'?: unknown[] })['!data']?.length;
    parentPort!.postMessage({ kind: 'done', expandedBytes: stageAms, rows });
  });
} else if (process.argv[2] === 'gen') {
  const n = 200_000, c = 10;
  const aoa = Array.from({ length: n }, (_, r) => Array.from({ length: c }, (_, k) => r * c + k + 0.5));
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'S');
  writeFileSync(process.argv[3], new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer));
  console.log(`wrote ${process.argv[3]} ${statSync(process.argv[3]).size} bytes, ${n * c} cells`);
} else {
  const w = new Worker(new URL(import.meta.url), { workerData: { file: process.argv[3] } });
  await new Promise((r) => w.once('message', r));
  const base = status('VmRSS');
  w.postMessage('go');
  const done = await new Promise<Record<string, unknown>>((r) => w.once('message', r));
  console.log(JSON.stringify({ baseRssMiB: Math.round(base), peakRssMiB: Math.round(status('VmHWM')), peakOverBaseMiB: Math.round(status('VmHWM') - base), ...done, node: process.version }));
  await w.terminate();
}
