// Stage A must fail closed: a failed, malformed or interrupted validation never reaches
// SheetJS, and every rejection is a typed import error (no raw RangeError/TypeError leaks).
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { importWorkbook, type SheetJsLike } from '../../src/io/importWorkbook.ts';
import { stageA } from '../../src/io/guards.ts';
import { isImportError } from '../../src/io/limits.ts';
import { buildZip, minimalXlsxEntries } from './zipBuilder.ts';

function spy(): SheetJsLike & { calls: number; seen: Uint8Array[] } {
  const s = {
    calls: 0,
    seen: [] as Uint8Array[],
    read: (bytes: Uint8Array) => {
      s.calls++;
      s.seen.push(bytes);
      return { SheetNames: ['S'], Sheets: { S: { '!data': [[{ t: 'n', v: 1 }]] } } };
    },
  };
  return s as SheetJsLike & { calls: number; seen: Uint8Array[] };
}

const valid = buildZip(minimalXlsxEntries([{ name: 'xl/sharedStrings.xml', data: '<sst/>'.repeat(40) }]));

async function outcome(bytes: Uint8Array): Promise<{ ok: boolean; err?: unknown; calls: number; seen: Uint8Array[] }> {
  const xl = spy();
  try {
    await importWorkbook('f.xlsx', bytes, xl, { trustedInAppReplica: true });
    return { ok: true, calls: xl.calls, seen: xl.seen };
  } catch (err) {
    return { ok: false, err, calls: xl.calls, seen: xl.seen };
  }
}

describe('Stage A fails closed', () => {
  it('the valid baseline passes and SheetJS receives exactly the validated bytes', async () => {
    const r = await outcome(valid);
    expect(r.ok).toBe(true);
    expect(r.calls).toBe(1);
    expect(r.seen[0]).toBe(valid);
  });

  it('a cancelled validation is a typed rejection and never reaches SheetJS', async () => {
    const ctl = new AbortController();
    ctl.abort();
    await expect(stageA(valid, { signal: ctl.signal })).rejects.toSatisfy(isImportError);
    const xl = spy();
    await expect(importWorkbook('f.xlsx', valid, xl, { signal: ctl.signal, trustedInAppReplica: true })).rejects.toSatisfy(isImportError);
    expect(xl.calls).toBe(0);
  });

  it('empty, signature-only and tiny inputs are typed rejections', async () => {
    for (const bytes of [new Uint8Array(0), new Uint8Array([0x50, 0x4b, 3, 4]), new Uint8Array([0x50, 0x4b, 5, 6, 0, 0])]) {
      const r = await outcome(bytes);
      expect(r.ok).toBe(false);
      expect(isImportError(r.err)).toBe(true);
      expect(r.calls).toBe(0);
    }
  });

  it('data appended after the end-of-central-directory record is rejected', async () => {
    const appended = new Uint8Array(valid.length + 16);
    appended.set(valid);
    const r = await outcome(appended);
    expect(r.ok).toBe(false);
    expect(isImportError(r.err)).toBe(true);
    expect(r.calls).toBe(0);
  });

  it('every truncation of a valid package is a typed rejection before SheetJS', async () => {
    for (let len = 0; len < valid.length; len += Math.max(1, Math.floor(valid.length / 97))) {
      const r = await outcome(valid.slice(0, len));
      expect(r.ok, `len ${len}`).toBe(false);
      expect(isImportError(r.err), `len ${len}: ${String(r.err)}`).toBe(true);
      expect(r.calls).toBe(0);
    }
  });

  // Fuzz: corrupt 1–4 bytes anywhere. Either Stage A accepts (the corruption hit bytes it does
  // not interpret, e.g. inside compressed data that still inflates to a matching CRC, or a
  // file-modified timestamp) and SheetJS is called once, or it rejects with a typed error and
  // SheetJS is never called. No third outcome (untyped exception, SheetJS after a failure).
  it('random byte corruption: typed rejection before SheetJS, or a clean pass', async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.tuple(fc.nat(valid.length - 1), fc.integer({ min: 1, max: 255 })), { minLength: 1, maxLength: 4 }),
      async (edits) => {
        const bytes = valid.slice();
        for (const [i, x] of edits) bytes[i] ^= x;
        const r = await outcome(bytes);
        if (r.ok) {
          expect(r.calls).toBe(1);
        } else {
          expect(isImportError(r.err), String(r.err)).toBe(true);
          expect(r.calls).toBe(0);
        }
      },
    ), { numRuns: 400 });
  });
});
