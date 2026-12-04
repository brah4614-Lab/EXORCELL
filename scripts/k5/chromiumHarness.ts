/// <reference lib="dom" />
// Dedicated-Worker harness for K5 memory evidence in Chromium. Built to a classic script by
// measureChromium.ts. NOT part of the application bundle. Fetches the fixture into one
// ArrayBuffer (like a File read), then runs Stage A + OOXML classification on 'go'.
import { stageA } from '../../src/io/guards.ts';
import { classifyXlsx } from '../../src/io/fileType.ts';
import { configure } from '@zip.js/zip.js/lib/zip-core-native.js';

let bytes = new Uint8Array(0);
const ctx = self as unknown as { postMessage(m: unknown): void; onmessage: ((e: MessageEvent) => void) | null };
ctx.onmessage = async (e: MessageEvent) => {
  const msg = e.data as { kind: 'load'; url: string; chunkSize?: number } | { kind: 'go' };
  if (msg.kind === 'load') {
    if (msg.chunkSize) configure({ chunkSize: msg.chunkSize }); // experiment hook only; unset = the production setting from guards.ts
    bytes = new Uint8Array(await (await fetch(msg.url)).arrayBuffer());
    ctx.postMessage({ kind: 'loaded', bytes: bytes.length });
    return;
  }
  const t0 = performance.now();
  try {
    const a = await stageA(bytes);
    classifyXlsx(a);
    ctx.postMessage({ kind: 'done', ok: true, ms: performance.now() - t0, actualTotalBytes: a.actualTotalBytes, retained: a.retainedPayloadBytes });
  } catch (err) {
    const x = err as { constructor: { name: string }; message: string; limit?: string };
    ctx.postMessage({ kind: 'done', ok: false, ms: performance.now() - t0, error: `${x.constructor.name}${x.limit ? `(${x.limit})` : ''}`, message: x.message.slice(0, 120) });
  }
};
