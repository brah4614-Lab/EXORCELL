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

const valid = buildZip(minimalXlsxEntries([{ name: 'xl/sharedStrings.xml', data: '<sst>' + '<si/>'.repeat(40) + '</sst>' }]));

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
    expect(r.seen[0]).toEqual(valid);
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

  // EXHAUSTIVE over a deliberately small, bounded fixture: every proper prefix, offset 0..length-1.
  it('EVERY truncation offset of the small valid package is a typed rejection before SheetJS', async () => {
    const small = buildZip(minimalXlsxEntries());
    expect(small.length).toBeLessThan(8192); // bounded: keeps "every offset" cheap and the claim honest
    for (let len = 0; len < small.length; len++) {
      const r = await outcome(small.slice(0, len));
      expect(r.ok, `len ${len}`).toBe(false);
      expect(isImportError(r.err), `len ${len}: ${String(r.err)}`).toBe(true);
      expect(r.calls).toBe(0);
    }
    expect((await outcome(small)).ok).toBe(true); // the untruncated fixture itself is accepted
  });

  // SAMPLED (about 97 offsets by stride) over a larger fixture. Not exhaustive.
  it('SAMPLED truncation offsets (stride) of a larger valid package are typed rejections before SheetJS', async () => {
    for (let len = 0; len < valid.length; len += Math.max(1, Math.floor(valid.length / 97))) {
      const r = await outcome(valid.slice(0, len));
      expect(r.ok, `len ${len}`).toBe(false);
      expect(isImportError(r.err), `len ${len}: ${String(r.err)}`).toBe(true);
      expect(r.calls).toBe(0);
    }
  });

  // Seeded randomized check (400 runs, fixed seed). This is a regression sample, NOT a proof of
  // exhaustive adversarial coverage; the deterministic fixtures in guards.test.ts/ooxml.test.ts are
  // the actual coverage claims.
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
    ), { numRuns: 400, seed: 20261204 });
  });
});

describe('Stage A without DecompressionStream', () => {
  it('rejects explicitly (typed, before zip.js, SheetJS, any fetch or fallback inflater)', async () => {
    const g = globalThis as { DecompressionStream?: unknown; fetch?: unknown };
    const saved = { ds: g.DecompressionStream, fetch: g.fetch };
    const requests: unknown[] = [];
    try {
      g.fetch = (...a: unknown[]) => { requests.push(a); throw new Error('network is forbidden'); };
      for (const missing of [undefined, class { constructor() { throw new TypeError('unsupported format'); } }]) {
        g.DecompressionStream = missing;
        const xl = spy();
        const err = await importWorkbook('f.xlsx', valid, xl, { trustedInAppReplica: true }).then(() => null, (e) => e);
        expect(isImportError(err), String(err)).toBe(true);
        expect((err as { kind: string }).kind).toBe('unsupported-file');
        expect((err as Error).message).toMatch(/DecompressionStream is unavailable/);
        expect(xl.calls).toBe(0);
      }
      expect(requests).toHaveLength(0);
    } finally {
      g.DecompressionStream = saved.ds;
      g.fetch = saved.fetch;
    }
    const ok = spy();
    await importWorkbook('f.xlsx', valid, ok, { trustedInAppReplica: true });
    expect(ok.calls).toBe(1);
  });
});
