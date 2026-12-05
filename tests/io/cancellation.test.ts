// K5: cancellation is observed while ONE entry is being inflated, is typed distinctly from
// archive corruption, and never lets SheetJS run.
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike } from '../../src/io/importWorkbook.ts';
import { stageA } from '../../src/io/guards.ts';
import { ImportCancelled, InvalidArchive, isImportError } from '../../src/io/limits.ts';
import { buildZip, minimalXlsxEntries } from './zipBuilder.ts';

const BIG = 64 * 1024 * 1024; // 64 MB of zeros: a few tens of KB compressed, so inflation is the long step
const ONE_MB = 1024 * 1024;
const bigZip = () => buildZip(minimalXlsxEntries([{ name: 'xl/cancellation-fixture.bin', data: new Uint8Array(BIG) }]));

function spy(): SheetJsLike & { calls: number } {
  const s = { calls: 0, read: () => { s.calls++; return { SheetNames: ['S'], Sheets: { S: {} } }; } };
  return s;
}

describe('cancellation during a single decompression stream', () => {
  it('stops inflating one large entry soon after abort, with a typed ImportCancelled', async () => {
    const ctl = new AbortController();
    let aborted = false;
    let maxSeen = 0;
    const err = await stageA(bigZip(), {
      signal: ctl.signal,
      onChunk: (name, bytes) => {
        if (name !== 'xl/cancellation-fixture.bin') return;
        maxSeen = Math.max(maxSeen, bytes);
        if (!aborted && bytes >= ONE_MB) { aborted = true; ctl.abort(); }
      },
    }).catch((e) => e);
    expect(aborted, 'abort must have been triggered mid-entry').toBe(true);
    expect(err).toBeInstanceOf(ImportCancelled);
    expect(err).not.toBeInstanceOf(InvalidArchive);
    expect((err as ImportCancelled).kind).toBe('cancelled');
    // Promptness: nowhere near the 64 MB entry; at most a few chunks past the abort point.
    expect(maxSeen).toBeLessThan(ONE_MB + 8 * ONE_MB);
    expect(maxSeen).toBeLessThan(BIG / 4);
  });

  it('importWorkbook: cancellation mid-entry never reaches SheetJS and is an import error', async () => {
    // A signal whose `aborted` flips after N reads. Reads happen at fixed points before the big entry
    // and then once per inflated chunk, so tripping at N=40 can only happen inside the big entry.
    const sig = countingSignal(40);
    const xl = spy();
    const err = await importWorkbook('f.xlsx', bigZip(), xl, { signal: sig as unknown as AbortSignal, trustedInAppReplica: true }).catch((e) => e);
    expect(err).toBeInstanceOf(ImportCancelled);
    expect(isImportError(err)).toBe(true);
    expect(xl.calls).toBe(0);
    expect(sig.reads).toBeLessThan(40 + 20); // stopped within a few chunks of the trip point
    const full = countingSignal(Infinity);
    await stageA(bigZip(), { signal: full as unknown as AbortSignal });
    expect(full.reads, 'an uncancelled run reads the signal once per chunk').toBeGreaterThan(200);
  });

  it('a signal aborted with a custom reason is still ImportCancelled, not corruption', async () => {
    const ctl = new AbortController();
    const err = await stageA(bigZip(), {
      signal: ctl.signal,
      onChunk: (name, bytes) => { if (name === 'xl/cancellation-fixture.bin' && bytes >= ONE_MB) ctl.abort(new Error('user pressed cancel')); },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ImportCancelled);
  });

  it('abort before start and abort between entries are also ImportCancelled', async () => {
    const pre = new AbortController(); pre.abort();
    await expect(stageA(buildZip(minimalXlsxEntries()), { signal: pre.signal })).rejects.toBeInstanceOf(ImportCancelled);
    const ctl = new AbortController();
    const err = await stageA(buildZip(minimalXlsxEntries()), { signal: ctl.signal, onChunk: () => ctl.abort() }).catch((e) => e);
    expect(err).toBeInstanceOf(ImportCancelled);
  });

  it('without an abort the same large entry inflates fully (the budget, not cancellation, is what bounds it)', async () => {
    const r = await stageA(bigZip());
    expect(r.actualTotalBytes).toBeGreaterThan(BIG);
  });

  it('genuine corruption stays InvalidArchive when no abort was requested', async () => {
    const bad = buildZip(minimalXlsxEntries([{ name: 'xl/x.xml', data: 'abc', central: { crc: 1 }, local: { crc: 1 } }]));
    const err = await stageA(bad, { signal: new AbortController().signal }).catch((e) => e);
    expect(err).toBeInstanceOf(InvalidArchive);
    expect(err).not.toBeInstanceOf(ImportCancelled);
  });
});

function countingSignal(tripAfter: number) {
  const sig = {
    reads: 0,
    get aborted() { return ++sig.reads > tripAfter; },
    addEventListener() {},
    removeEventListener() {},
  };
  return sig;
}
