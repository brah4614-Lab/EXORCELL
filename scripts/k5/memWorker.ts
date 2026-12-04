// Runs Stage A + OOXML classification for one fixture inside a worker_thread (K5 memory evidence).
import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { stageA } from '../../src/io/guards.ts';
import { classifyXlsx } from '../../src/io/fileType.ts';

const raw = readFileSync(workerData.file as string);
const bytes = new Uint8Array(raw.length);
bytes.set(raw); // the single input copy, like the ArrayBuffer a File read produces in production
parentPort!.postMessage({ kind: 'loaded', bytes: bytes.length });
parentPort!.on('message', async () => {
  const t0 = performance.now();
  try {
    const a = await stageA(bytes);
    classifyXlsx(a);
    parentPort!.postMessage({ kind: 'done', ok: true, ms: performance.now() - t0, actualTotalBytes: a.actualTotalBytes, retained: a.retainedPayloadBytes });
  } catch (e) {
    const err = e as { constructor: { name: string }; message: string; limit?: string };
    parentPort!.postMessage({ kind: 'done', ok: false, ms: performance.now() - t0, error: `${err.constructor.name}${err.limit ? `(${err.limit})` : ''}`, message: err.message.slice(0, 120) });
  }
});
