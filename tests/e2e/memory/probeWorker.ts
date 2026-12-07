// Browser memory probe (test-only): a dedicated worker that runs the production import gate and
// SheetJS 0.20.3 exactly as the app worker does, on bytes posted by tests/e2e/browser-memory.spec.ts.
import * as XLSX from 'xlsx';
import { importWorkbook, type SheetJsLike } from '../../../src/io/importWorkbook.ts';

const scope = self as unknown as { postMessage(m: unknown): void; onmessage: ((e: MessageEvent) => void) | null };
const workerOrigin = self.location.origin;

scope.onmessage = async (e: MessageEvent) => {
  // This dedicated worker is created by the same-origin browser test page. Reject messages
  // unless the sender origin matches the worker's origin before reading or processing payloads.
  if (!workerOrigin || e.origin !== workerOrigin) {
    scope.postMessage({ ok: false, error: 'Rejected probe message from an unexpected origin' });
    return;
  }

  const data: unknown = e.data;
  if (!data || typeof data !== 'object') {
    scope.postMessage({ ok: false, error: 'Invalid probe message payload' });
    return;
  }
  const { name, bytes } = data as { name?: unknown; bytes?: unknown };
  if (typeof name !== 'string' || !(bytes instanceof ArrayBuffer)) {
    scope.postMessage({ ok: false, error: 'Probe message must contain a file name and ArrayBuffer' });
    return;
  }

  const t0 = performance.now();
  try {
    const { model } = await importWorkbook(name, new Uint8Array(bytes), XLSX as unknown as SheetJsLike, { trustedInAppReplica: true });
    let cells = 0;
    for (const sheet of model.sheets()) for (const _c of sheet.entries()) cells++;
    scope.postMessage({ ok: true, ms: Math.round(performance.now() - t0), cells });
  } catch (err) {
    scope.postMessage({ ok: false, ms: Math.round(performance.now() - t0), error: String(err) });
  }
};
scope.postMessage({ ready: true });
