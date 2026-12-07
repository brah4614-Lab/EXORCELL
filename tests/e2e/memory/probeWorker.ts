// Browser memory probe (test-only): a dedicated worker that runs the production import gate and
// SheetJS 0.20.3 exactly as the app worker does, on bytes posted by tests/e2e/browser-memory.spec.ts.
import * as XLSX from 'xlsx';
import { importWorkbook, type SheetJsLike } from '../../../src/io/importWorkbook.ts';

const TEST_ONLY_PROBE_SENTINEL = 'EXORCELL_TEST_ONLY_PROBE_WORKER_SENTINEL_20261207';
const scope = self as unknown as { postMessage(m: unknown): void; onmessage: ((e: MessageEvent) => void) | null };

// This is a DedicatedWorkerGlobalScope handler, not a cross-document Window.postMessage listener.
// Its messages arrive over the private MessagePort associated with the Worker created by the test page.
// MessagePort message events do not carry a sender origin; e.origin is empty and cannot authenticate
// this channel. The worker is created only by browser-memory.spec.ts and is not shared with other pages.

// codeql[js/missing-origin-check] DedicatedWorker MessagePort events carry no sender origin; this worker is private to its creator.
scope.onmessage = async (e: MessageEvent) => {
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
scope.postMessage({ ready: true, sentinel: TEST_ONLY_PROBE_SENTINEL });
