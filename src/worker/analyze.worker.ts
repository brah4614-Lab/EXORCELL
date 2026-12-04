// Analysis worker. Imported with ?worker&inline, so it is embedded in the main bundle and
// started from a Blob URL: no network request and no dynamic or classic script loading.
// It keeps the current model in memory for comparison and fix-preview requests.
import * as XLSX from 'xlsx';
import { addr } from '../core/a1.ts';
import { calibrate } from '../core/evaluator/calibration.ts';
import { displayValue, fromCell } from '../core/evaluator/values.ts';
import type { WorkbookModel } from '../core/model.ts';
import { runDetectors } from '../detectors/index.ts';
import { previewFix } from '../detectors/fixPreview.ts';
import { compareSource } from '../detectors/truncation.ts';
import { buildPHEReplica, buildRRReplica, PHE_CSV_NAME, PHE_XLS_NAME, RR_FILE_NAME } from '../demo/replicas.ts';
import type { Finding } from '../findings/types.ts';
import { importWorkbook, type SheetJsLike } from '../io/importWorkbook.ts';
import { isImportError } from '../io/limits.ts';
import { CSV_MAX_BYTES, CsvError, parseCsv } from '../io/sourceCsv.ts';
import type { DownloadFile, FromWorker, ModelSummary, SheetData, ToWorker } from './protocol.ts';

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<ToWorker>) => void) | null;
}
const scope = self as unknown as WorkerScope;
const sheetjs = XLSX as unknown as SheetJsLike;
const writer = XLSX as unknown as Parameters<typeof buildRRReplica>[0];

let model: WorkbookModel | null = null;
let findings: Finding[] = [];

function post(msg: FromWorker, transfer: Transferable[] = []): void {
  scope.postMessage(msg, transfer);
}

function sheetData(m: WorkbookModel): SheetData[] {
  return m.sheets().map((s) => {
    const cells = [...s.entries()];
    const rows = new Int32Array(cells.length);
    const cols = new Int32Array(cells.length);
    const display: string[] = new Array(cells.length);
    const formulas: (string | null)[] = new Array(cells.length);
    const unsupported: (string | null)[] = new Array(cells.length);
    cells.forEach((c, i) => {
      rows[i] = c.row;
      cols[i] = c.col;
      display[i] = displayValue(fromCell(c.value));
      formulas[i] = c.formula !== undefined ? `=${c.formula}` : null;
      unsupported[i] = c.unsupported?.join(', ') ?? null;
    });
    return { name: s.name, lastRow: s.lastRow, lastCol: s.lastCol, rows, cols, display, formulas, unsupported };
  });
}

async function analyze(requestId: string, fileName: string, bytes: Uint8Array, trustedInAppReplica = false): Promise<{ summary: ModelSummary; findings: Finding[] }> {
  const progress = (stage: string, pct: number) => post({ kind: 'progress', requestId, stage, pct });
  const t0 = performance.now();
  const { model: m, stage } = await importWorkbook(fileName, bytes, sheetjs, { onProgress: progress, trustedInAppReplica });
  const t1 = performance.now();
  progress('Calibrating the evaluator', 35);
  const calibration = calibrate(m, addr);
  const low = new Set(calibration.filter((c) => c.lowConfidence).map((c) => c.sheet));
  const t2 = performance.now();
  const fs = runDetectors(m, { lowConfidenceSheets: low, onProgress: progress });
  const t3 = performance.now();
  progress('Preparing results', 95);
  model = m;
  findings = fs;
  const summary: ModelSummary = {
    fileName, container: m.container, sha256: m.sha256, sheets: sheetData(m), calibration,
    zipEntries: stage.entries, decompressedBytes: stage.decompressedBytes,
    timings: { importMs: Math.round(t1 - t0), calibrateMs: Math.round(t2 - t1), detectMs: Math.round(t3 - t2) },
  };
  return { summary, findings: fs };
}

scope.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const msg = ev.data;
  if (msg.kind === 'init') {
    post({ kind: 'ready', workerId: msg.workerId });
    return;
  }
  const { requestId } = msg;
  try {
    switch (msg.kind) {
      case 'analyze': {
        model = null;
        findings = [];
        const r = await analyze(requestId, msg.fileName, new Uint8Array(msg.bytes));
        post({ kind: 'result', requestId, ...r });
        return;
      }
      case 'replica': {
        model = null;
        findings = [];
        post({ kind: 'progress', requestId, stage: 'Generating the illustrative replica in your browser', pct: 2 });
        const t0 = performance.now();
        const files: DownloadFile[] = [];
        let csvText: string | undefined;
        let target: DownloadFile;
        if (msg.which === 'rr') {
          target = { name: RR_FILE_NAME, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: buildRRReplica(writer) };
          files.push(target);
        } else {
          const { xls, csv } = buildPHEReplica(writer);
          target = { name: PHE_XLS_NAME, mime: 'application/vnd.ms-excel', bytes: xls };
          csvText = csv;
          files.push(target, { name: PHE_CSV_NAME, mime: 'text/csv', bytes: new TextEncoder().encode(csv) });
        }
        const genMs = Math.round(performance.now() - t0);
        const r = await analyze(requestId, target.name, target.bytes, true);
        post({ kind: 'result', requestId, ...r, summary: { ...r.summary, timings: { ...r.summary.timings, replicaGenerationMs: genMs } }, files, csvText });
        return;
      }
      case 'compareSource': {
        if (!model) throw new Error('Analyze a workbook first.');
        if (msg.csvBytes.byteLength > CSV_MAX_BYTES) throw new CsvError('The source CSV exceeds the 50 MB file-size limit.', undefined, 'csv-size');
        let csvText: string;
        try {
          csvText = new TextDecoder('utf-8', { fatal: true }).decode(msg.csvBytes);
        } catch {
          throw new CsvError('The source CSV must be valid UTF-8.', undefined, 'csv-encoding');
        }
        const rows = parseCsv(csvText);
        const c = compareSource(model, {
          sheet: msg.sheet, csvRows: rows, hasHeader: msg.hasHeader,
          sourceKeyColumn: msg.sourceKeyColumn, sheetKeyColumn: msg.sheetKeyColumn, sameScopeConfirmed: msg.sameScopeConfirmed,
        });
        post({ kind: 'comparison', requestId, comparison: { ...c, inferredCause: [...c.inferredCause], findings: [...c.findings] } });
        return;
      }
      case 'previewFix': {
        if (!model) throw new Error('Analyze a workbook first.');
        const f = findings.find((x) => x.id === msg.findingId);
        if (!f) throw new Error('Unknown finding.');
        const result = previewFix(model, f);
        post({ kind: 'preview', requestId, findingId: f.id, changes: result.changes, result });
        return;
      }
    }
  } catch (e) {
    const errorKind = isImportError(e) ? e.kind : e instanceof CsvError ? 'csv-error' : 'internal-error';
    post({ kind: 'error', requestId, message: e instanceof Error ? e.message : String(e), errorKind });
  }
};
