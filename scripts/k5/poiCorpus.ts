import { readFile, readdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import * as XLSX from 'xlsx';
import { importWorkbook, type SheetJsLike } from '../../src/io/importWorkbook.ts';
import { FILE_LIMITS, isImportError } from '../../src/io/limits.ts';

const POI_REVISION = '2e87c6f045a251a5687016b3d1726ff55996195b';
const EXPECTED_WORKBOOKS = 771;
const root = process.argv[2];
const output = process.argv[3];
if (!root || !output) {
  throw new Error('Usage: node --expose-gc scripts/k5/poiCorpus.ts <spreadsheet-dir> <report.json>');
}

const entries = await readdir(root, { withFileTypes: true });
const names = entries
  .filter((entry) => entry.isFile() && ['.xls', '.xlsx'].includes(extname(entry.name).toLowerCase()))
  .map((entry) => entry.name)
  .sort((a, b) => a.localeCompare(b, 'en'));
if (names.length !== EXPECTED_WORKBOOKS) {
  throw new Error('Pinned Apache POI corpus changed: expected ' + EXPECTED_WORKBOOKS + ' .xls/.xlsx files, found ' + names.length);
}

type Case = {
  file: string;
  format: string;
  bytes: number;
  status: 'accepted' | 'rejected';
  errorKind?: string;
  errorName?: string;
  message?: string;
  elapsedMs: number;
  sheetCount?: number;
  nonEmptyCells?: number;
};
const cases: Case[] = [];
const parser = XLSX as unknown as SheetJsLike;
let accepted = 0;
let rejected = 0;
let maxFileBytes = 0;
let peakRssBytes = process.memoryUsage().rss;
const started = Date.now();

for (let i = 0; i < names.length; i++) {
  const name = names[i];
  const path = join(root, name);
  let bytes: Uint8Array | null = new Uint8Array(await readFile(path));
  const size = bytes.byteLength;
  maxFileBytes = Math.max(maxFileBytes, size);
  const t0 = performance.now();
  try {
    // This is a compatibility harness only: it exercises the exact Stage-A and pinned SheetJS
    // path while bypassing the UI-release switch. No uploaded/user workbook gets this option.
    const imported = await importWorkbook(name, bytes, parser, { trustedInAppReplica: true });
    let cells = 0;
    for (const sheet of imported.model.sheets()) cells += [...sheet.entries()].length;
    cases.push({
      file: name,
      format: imported.model.container,
      bytes: size,
      status: 'accepted',
      elapsedMs: Math.round(performance.now() - t0),
      sheetCount: imported.model.sheets().length,
      nonEmptyCells: cells,
    });
    accepted++;
  } catch (error) {
    const typed = isImportError(error) ? error : null;
    cases.push({
      file: name,
      format: extname(name).slice(1).toLowerCase(),
      bytes: size,
      status: 'rejected',
      errorKind: typed?.kind ?? 'unexpected-error',
      errorName: error instanceof Error ? error.name : typeof error,
      message: (error instanceof Error ? error.message : String(error)).slice(0, 300),
      elapsedMs: Math.round(performance.now() - t0),
    });
    rejected++;
  } finally {
    bytes = null;
    if (typeof globalThis.gc === 'function') globalThis.gc();
    peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss);
  }
  if ((i + 1) % 25 === 0 || i + 1 === names.length) {
    process.stdout.write('Apache POI workbook compatibility: ' + (i + 1) + '/' + names.length + '\n');
  }
}

// The pinned corpus includes real legacy VBA workbooks. Keep them as explicit regression controls:
 // accepting them would contradict the release's macro-free XLS subset.
const requiredMacroSamples = ['SimpleMacro.xls', 'SquareMacro.xls'];
for (const file of requiredMacroSamples) {
  const sample = cases.find((item) => item.file.toLowerCase() === file.toLowerCase());
  if (!sample || sample.status !== 'rejected' || sample.errorKind !== 'unsupported-file') {
    throw new Error(file + ' must be rejected as an unsupported VBA macro workbook.');
  }
}

const byErrorKind: Record<string, number> = {};
for (const item of cases) {
  if (item.status === 'rejected') {
    const key = item.errorKind ?? 'unknown';
    byErrorKind[key] = (byErrorKind[key] ?? 0) + 1;
  }
}
const report = {
  schemaVersion: 1,
  source: {
    repository: 'https://github.com/apache/poi',
    revision: POI_REVISION,
    directory: 'test-data/spreadsheet',
    expectedXlsAndXlsxFiles: EXPECTED_WORKBOOKS,
  },
  limits: {
    maxFileBytes: FILE_LIMITS.maxFileBytes,
    maxSheets: FILE_LIMITS.maxSheets,
    maxNonEmptyCells: FILE_LIMITS.maxNonEmptyCells,
  },
  summary: {
    total: cases.length,
    accepted,
    rejected,
    rejectedByKind: byErrorKind,
    maxFileBytes,
    peakProcessRssBytes: peakRssBytes,
    elapsedMs: Date.now() - started,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  },
  cases,
};
await writeFile(output, JSON.stringify(report, null, 2) + '\n', 'utf8');
process.stdout.write('\nAPACHE_POI_CORPUS_SUMMARY\n' + JSON.stringify(report.summary, null, 2) + '\n');
