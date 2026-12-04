// K5: adversarial acceptance tests for the legacy-XLS CFB/BIFF validator (independent of XLSX).
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { validateXls } from '../../src/io/cfb.ts';
import { importWorkbook, type SheetJsLike } from '../../src/io/importWorkbook.ts';
import { InvalidArchive, UnsupportedFile, isImportError } from '../../src/io/limits.ts';
import { biff8Globals, buildCfbEx, workbookStream, type Layout } from './cfbBuilder.ts';

const NOSTREAM = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;

type Built = { bytes: Uint8Array; layout: Layout };
const regular = (major: 3 | 4 = 3): Built => buildCfbEx({ major, streams: [{ name: 'Workbook', data: workbookStream(9000) }] });
const mini = (): Built => buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(300) }] });
const two = (): Built => buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(9000) }, { name: 'Other', data: new Uint8Array(100) }] });
const dvOf = (b: Built) => new DataView(b.bytes.buffer);

function mut(b: Built, f: (dv: DataView, l: Layout, bytes: Uint8Array) => void): Uint8Array {
  const copy = { bytes: b.bytes.slice(), layout: b.layout };
  f(dvOf(copy), b.layout, copy.bytes);
  return copy.bytes;
}
function bad(bytes: Uint8Array, re: RegExp, cls: typeof InvalidArchive | typeof UnsupportedFile = InvalidArchive) {
  let err: unknown;
  try { validateXls(bytes); } catch (e) { err = e; }
  expect(err, 'expected rejection').toBeInstanceOf(cls);
  expect((err as Error).message).toMatch(re);
}
const dirOff = (l: Layout, i: number, field: number) => l.dirEntryOffset(i) + field;
const L = 68, R = 72, C = 76, START = 116, SIZE = 120;

describe('CFB: valid containers', () => {
  it('regular v3, mini v3, regular v4, BIFF5 "Book", multi-stream', () => {
    expect(validateXls(regular().bytes)).toEqual({ stream: 'Workbook', biff: 'BIFF8' });
    expect(validateXls(mini().bytes)).toEqual({ stream: 'Workbook', biff: 'BIFF8' });
    expect(validateXls(regular(4).bytes)).toEqual({ stream: 'Workbook', biff: 'BIFF8' });
    expect(validateXls(buildCfbEx({ streams: [{ name: 'Book', data: workbookStream(9000, 0x0500) }] }).bytes)).toEqual({ stream: 'Book', biff: 'BIFF5' });
    expect(validateXls(two().bytes).stream).toBe('Workbook');
    expect(validateXls(buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(300) }, { name: 'Other', data: new Uint8Array(5000) }] }).bytes).biff).toBe('BIFF8');
  });
  it('accepts a multi-sector mini stream with two mini streams sharing the container', () => {
    const b = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(3000) }, { name: 'Other', data: new Uint8Array(900) }] });
    expect(validateXls(b.bytes).biff).toBe('BIFF8');
  });
  it('accepts a file with more than 109 FAT sectors (DIFAT chain)', () => {
    const b = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(9000) }], fatPad: 14_100 });
    expect(b.layout.difatSectors.length).toBeGreaterThan(0);
    expect(validateXls(b.bytes).biff).toBe('BIFF8');
  });
  it('is case-insensitive about the stream name like SheetJS, and reports the canonical name', () => {
    expect(validateXls(buildCfbEx({ streams: [{ name: 'WORKBOOK', data: workbookStream(9000) }] }).bytes).stream).toBe('Workbook');
  });
});

describe('CFB: generic and non-CFB files', () => {
  it('rejects generic CFB (no Workbook/Book) as unsupported', () => {
    bad(buildCfbEx({ streams: [{ name: 'WordDocument', data: new Uint8Array(5000) }] }).bytes, /does not contain an Excel workbook/, UnsupportedFile);
    bad(buildCfbEx({ streams: [] }).bytes, /does not contain an Excel workbook/, UnsupportedFile);
  });
  it('rejects non-CFB input', () => bad(new Uint8Array(1000), /Not a compound file/, UnsupportedFile));
});

describe('CFB: header', () => {
  const b = regular();
  it('byte order, version/sector-size disagreement, mini sector size, cutoff, dir sector count', () => {
    bad(mut(b, (d) => d.setUint16(28, 0xfeff, true)), /byte order/);
    bad(mut(b, (d) => d.setUint16(26, 4, true)), /version and sector size/);
    bad(mut(b, (d) => d.setUint16(30, 12, true)), /version and sector size/);
    bad(mut(b, (d) => d.setUint16(32, 7, true)), /mini sector size/);
    bad(mut(b, (d) => d.setUint32(56, 8192, true)), /cutoff/);
    bad(mut(b, (d) => d.setUint32(40, 1, true)), /directory sector count/);
    bad(mut(regular(4), (d) => d.setUint32(40, 7, true)), /directory sector count/);
  });
  it('FAT count zero or beyond the file', () => {
    bad(mut(b, (d) => d.setUint32(44, 0, true)), /FAT sector count/);
    bad(mut(b, (d) => d.setUint32(44, 5000, true)), /FAT sector count/);
  });
  it('a v4 file shorter than its 4096-byte header sector', () => bad(mut(regular(4), () => undefined).slice(0, 3000), /header sector truncated|file too small/));
});

describe('CFB: FAT and DIFAT', () => {
  it('FAT list entry out of bounds, duplicated, or not marked as FAT', () => {
    bad(mut(regular(), (d) => d.setUint32(76, 99999, true)), /out of bounds/);
    bad(mut(regular(), (d) => d.setUint32(76, ENDOFCHAIN, true)), /FAT sector list entry/);
    const b = regular();
    bad(mut(b, (d, l) => d.setUint32(l.fatEntryOffset(l.fatSectors[0]), FREESECT, true)), /not marked as a FAT sector/);
    const wide = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(9000) }], fatPad: 200 });
    expect(wide.layout.fatSectors.length).toBe(2);
    bad(mut(wide, (d) => d.setUint32(80, wide.layout.fatSectors[0], true)), /used twice/);
  });
  it('DIFAT: count mismatch, unterminated chain, unmarked sector, out-of-range link', () => {
    const big = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(9000) }], fatPad: 14_100 });
    bad(mut(big, (d) => d.setUint32(72, 0, true)), /DIFAT sector count/);
    bad(mut(big, (d, l) => d.setUint32(l.sectorOffset(l.difatSectors[0]) + l.ss - 4, 5, true)), /DIFAT chain does not end|used twice/);
    bad(mut(big, (d, l) => d.setUint32(l.fatEntryOffset(l.difatSectors[0]), FREESECT, true)), /not marked as a DIFAT sector/);
    bad(mut(big, (d) => d.setUint32(68, ENDOFCHAIN, true)), /DIFAT chain ends early/);
    bad(mut(big, (d, l) => d.setUint32(l.sectorOffset(l.difatSectors[0]), 0x7fffffff, true)), /FAT sector list entry|out of bounds/);
  });
  it('DIFAT start without DIFAT sectors', () => bad(mut(regular(), (d) => d.setUint32(68, 3, true)), /DIFAT start/));
});

describe('CFB: directory', () => {
  it('directory chain: cycle, out of bounds, free sector', () => {
    const b = regular();
    bad(mut(b, (d, l) => d.setUint32(l.fatEntryOffset(l.dirSectors[0]), l.dirSectors[0], true)), /used twice/);
    bad(mut(b, (d) => d.setUint32(48, 99999, true)), /leaves the FAT|out of bounds/);
    bad(mut(b, (d, l) => d.setUint32(48, l.totalSectors - 1 + 50, true)), /leaves the FAT|out of bounds/);
    bad(mut(b, (d, l) => d.setUint32(l.fatEntryOffset(l.dirSectors[0]), FREESECT, true)), /leaves the FAT/);
  });
  it('tree: self reference, out-of-range reference, unallocated reference, shared node, unreachable entry', () => {
    const b = two();
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 1, L), 1, true)), /referenced twice/);
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 1, L), 4000, true)), /out of bounds/);
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 2, R), 3, true)), /unallocated entry/);
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 2, L), 1, true)), /referenced twice/);
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 1, R), NOSTREAM, true)), /unreachable/);
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 0, R), 1, true)), /root entry has siblings/);
  });
  it('root rules and entry fields', () => {
    const b = two();
    bad(mut(b, (_d, l, by) => { by[l.dirEntryOffset(0) + 66] = 1; }), /not the root storage/);
    bad(mut(b, (_d, l, by) => { by[l.dirEntryOffset(2) + 66] = 5; }), /second root storage/);
    bad(mut(b, (_d, l, by) => { by[l.dirEntryOffset(2) + 66] = 9; }), /unknown object type/);
    bad(mut(b, (d, l) => d.setUint16(dirOff(l, 1, 64), 17, true)), /name length/);
    bad(mut(b, (d, l) => d.setUint16(dirOff(l, 1, 64), 200, true)), /name length/);
    bad(mut(b, (d, l) => d.setUint16(dirOff(l, 1, 16), 0x41, true)), /not NUL-terminated/);
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 2, C), 1, true)), /has a child|referenced twice/);
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 1, SIZE + 4), 1, true)), /above 4 GB/);
  });
});

describe('CFB: stream selection (validator and SheetJS must see the same stream)', () => {
  const rename = (b: Built, idx: number, name: string) => mut(b, (d, l) => {
    const p = l.dirEntryOffset(idx);
    for (let i = 0; i < 32; i++) d.setUint16(p + i * 2, 0, true);
    for (let i = 0; i < name.length; i++) d.setUint16(p + i * 2, name.charCodeAt(i), true);
    d.setUint16(p + 64, (name.length + 1) * 2, true);
  });
  it('Workbook plus Book, or a case-variant duplicate, is ambiguous', () => {
    bad(rename(two(), 2, 'Book'), /more than one Workbook\/Book/);
    bad(rename(two(), 2, 'workbook'), /more than one Workbook\/Book/);
  });
  it('a duplicate hidden in an unallocated slot is still ambiguous', () => {
    const b = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(9000) }] });
    bad(mut(b, (d, l, by) => {
      const p = l.dirEntryOffset(3);
      'Book'.split('').forEach((ch, i) => d.setUint16(p + i * 2, ch.charCodeAt(0), true));
      d.setUint16(p + 64, 10, true);
      by[p + 66] = 0;
    }), /more than one Workbook\/Book/);
  });
  it('Workbook that is a storage, or nested under another storage, is rejected', () => {
    bad(mut(regular(), (_d, l, by) => { by[l.dirEntryOffset(1) + 66] = 1; }), /not a stream/);
    // root -> Dir (storage) -> Workbook (stream): not a direct child of the root.
    const b = buildCfbEx({ streams: [{ name: 'Dir', data: new Uint8Array(0) }, { name: 'Workbook', data: workbookStream(9000) }] });
    bad(mut(b, (d, l, by) => {
      by[l.dirEntryOffset(1) + 66] = 1;
      d.setUint32(dirOff(l, 1, R), NOSTREAM, true);
      d.setUint32(dirOff(l, 1, C), 2, true);
    }), /not a direct child of the root/);
  });
});

describe('CFB: stream chains, mini streams and overlap', () => {
  it('regular chain: cycle, too short, too long, into a free sector, out of bounds', () => {
    const b = regular();
    const [first, second] = b.layout.streamSectors[0];
    const last = b.layout.streamSectors[0].at(-1) as number;
    bad(mut(b, (d, l) => d.setUint32(l.fatEntryOffset(last), first, true)), /used twice/);
    bad(mut(b, (d, l) => d.setUint32(l.fatEntryOffset(first), ENDOFCHAIN, true)), /chain length does not match/);
    bad(mut(b, (d, l) => d.setUint32(l.fatEntryOffset(last), last + 1, true)), /leaves the FAT|chain length|used twice|out of bounds/);
    bad(mut(b, (d, l) => d.setUint32(l.fatEntryOffset(second), FREESECT, true)), /leaves the FAT/);
    bad(mut(b, (d, l) => d.setUint32(l.fatEntryOffset(second), 99999, true)), /leaves the FAT|out of bounds/);
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 1, SIZE), 4097, true)), /chain length does not match/);
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 1, START), NOSTREAM, true)), /leaves the FAT/);
  });
  it('a stream chain that runs through the directory or FAT sectors', () => {
    const b = regular();
    bad(mut(b, (d, l) => d.setUint32(l.fatEntryOffset(b.layout.streamSectors[0][1]), l.dirSectors[0], true)), /used twice/);
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 1, START), l.fatSectors[0], true)), /used twice/);
  });
  it('two streams overlapping in the FAT', () => {
    const b = two();
    const c = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(9000) }, { name: 'Other', data: new Uint8Array(9000) }] });
    bad(mut(c, (d, l) => d.setUint32(dirOff(l, 2, START), l.streamSectors[0][0], true)), /used twice/);
  });
  it('mini chain: cycle, overlap between streams, out of the mini stream, too long, bad sizes', () => {
    const m = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(300) }, { name: 'Other', data: new Uint8Array(200) }] });
    const mfat = (i: number) => m.layout.sectorOffset(m.layout.miniFatSectors[0]) + i * 4;
    bad(mut(m, (d) => d.setUint32(mfat(1), 0, true)), /used twice|chain/);
    bad(mut(m, (d, l) => d.setUint32(dirOff(l, 2, START), 1, true)), /used twice/);
    bad(mut(m, (d) => d.setUint32(mfat(0), 9999, true)), /leaves the mini stream/);
    bad(mut(m, (d) => d.setUint32(mfat(0), FREESECT, true)), /leaves the mini stream/);
    bad(mut(m, (d, l) => d.setUint32(dirOff(l, 1, SIZE), 3000, true)), /chain length does not match|leaves the mini/);
    bad(mut(m, (d, l) => d.setUint32(dirOff(l, 0, SIZE), 64, true)), /does not match its size|mini stream is larger|leaves the mini/);
    bad(mut(m, (d, l) => d.setUint32(dirOff(l, 0, SIZE), 0, true)), /leaves the mini stream|mini stream is larger/);
    bad(mut(m, (d, l) => d.setUint32(dirOff(l, 0, START), l.dirSectors[0], true)), /used twice/);
  });
  it('mini FAT: count mismatch, missing, chain error', () => {
    const m = mini();
    bad(mut(m, (d) => d.setUint32(64, 2, true)), /mini FAT sector count mismatch|leaves the FAT|mini FAT/);
    bad(mut(m, (d) => d.setUint32(64, 0, true)), /mini FAT start without|mini stream is larger/);
    bad(mut(m, (d) => d.setUint32(60, 7777, true)), /leaves the FAT|out of bounds/);
  });
});

describe('BIFF: workbook-globals substream', () => {
  const withStream = (data: Uint8Array) => buildCfbEx({ streams: [{ name: 'Workbook', data }] }).bytes;
  const stream = (f: (g: Uint8Array) => Uint8Array) => withStream((() => { const o = new Uint8Array(6000); o.set(f(biff8Globals())); return o; })());
  it('no BOF, wrong BOF type/length/version, BIFF2-4 ids', () => {
    bad(withStream(new Uint8Array(6000)), /does not start with a BIFF BOF/);
    bad(stream((g) => { g[6] = 0x10; return g; }), /not a workbook-globals/);
    bad(stream((g) => { g[2] = 5; return g; }), /BOF record length/);
    bad(stream((g) => { g[5] = 0x07; return g; }), /unknown BIFF version/);
    bad(stream((g) => { g[0] = 0x09; g[1] = 0x04; return g; }), /BIFF2-BIFF4/, UnsupportedFile);
    bad(withStream(new Uint8Array([9, 8, 8, 0, 0, 6, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0].concat(new Array(5000).fill(0)))), /overruns|no EOF|record|record walk/);
  });
  it('record framing: no EOF, overrun, oversized record, nested BOF, EOF with a body', () => {
    bad(stream((g) => g.subarray(0, g.length - 4)), /no EOF/); // zeros follow: (0,0) records until the stream ends
    bad(stream((g) => { g[g.length - 8] = 0xff; g[g.length - 7] = 0xff; return g; }), /exceeds the BIFF maximum|overruns/);
    const nested = biff8Globals();
    const r = new Uint8Array([0x09, 0x08, 0x00, 0x00]);
    bad(stream(() => new Uint8Array([...nested.subarray(0, 20), ...r, ...nested.subarray(20)])), /nested BOF/);
    bad(stream((g) => { g[g.length - 2] = 1; return g; }), /EOF record with a body|exceeds|overruns|no EOF/);
  });
  it('a record whose length runs past the end of a short stream', () => {
    const tiny = new Uint8Array(biff8Globals().subarray(0, 20));
    bad(withStream(tiny), /no EOF|too short/);
    bad(withStream(new Uint8Array([9, 8, 16, 0, 0, 6, 5, 0])), /too short/);
  });
});

function spy(): SheetJsLike & { calls: number } {
  const s = { calls: 0, read: () => { s.calls++; return { SheetNames: ['S'], Sheets: { S: { '!data': [[{ t: 'n', v: 1 }]] } } }; } };
  return s;
}
describe('XLS gate: SheetJS handoff', () => {
  it('valid containers reach SheetJS exactly once, with the validated bytes', async () => {
    for (const b of [regular(), mini(), regular(4)]) {
      const xl = spy();
      const { model } = await importWorkbook('a.xls', b.bytes, xl, { trustedInAppReplica: true });
      expect(model.container).toBe('xls');
      expect(xl.calls).toBe(1);
    }
  });
  it('every rejected container never reaches SheetJS and is a typed import error', async () => {
    const b = two();
    const cases = [
      mut(b, (d, l) => d.setUint32(dirOff(l, 1, L), 1, true)),
      mut(b, (d) => d.setUint32(44, 0, true)),
      mut(regular(), (d, l) => d.setUint32(l.fatEntryOffset(l.streamSectors[0][0]), 0, true)),
      buildCfbEx({ streams: [{ name: 'WordDocument', data: new Uint8Array(5000) }] }).bytes,
      buildCfbEx({ streams: [{ name: 'Workbook', data: new Uint8Array(6000) }] }).bytes,
    ];
    for (const bytes of cases) {
      const xl = spy();
      const err = await importWorkbook('a.xls', bytes, xl, { trustedInAppReplica: true }).catch((e) => e);
      expect(isImportError(err), String(err)).toBe(true);
      expect(xl.calls).toBe(0);
    }
  });
  it('with the user-import policy disabled even a valid XLS is blocked before any CFB parsing', async () => {
    const xl = spy();
    await expect(importWorkbook('a.xls', regular().bytes, xl)).rejects.toThrow(/temporarily disabled/);
    expect(xl.calls).toBe(0);
  });
});

describe('CFB: truncation and seeded fuzzing', () => {
  it('EVERY truncation offset of a small mini-stream container is a typed rejection before SheetJS', async () => {
    const small = mini().bytes;
    expect(small.length).toBeLessThan(8192);
    for (let len = 0; len < small.length; len++) {
      const xl = spy();
      const err = await importWorkbook('a.xls', small.slice(0, len), xl, { trustedInAppReplica: true }).catch((e) => e);
      expect(isImportError(err), `len ${len}: ${String(err)}`).toBe(true);
      expect(xl.calls).toBe(0);
    }
  });
  it('SAMPLED truncations of a regular-stream container (stride) are typed rejections', async () => {
    const b = regular().bytes;
    for (let len = 0; len < b.length; len += 509) {
      const xl = spy();
      const err = await importWorkbook('a.xls', b.slice(0, len), xl, { trustedInAppReplica: true }).catch((e) => e);
      expect(isImportError(err), `len ${len}: ${String(err)}`).toBe(true);
      expect(xl.calls).toBe(0);
    }
  });
  it('seeded random byte corruption (regression sample, not a proof): typed rejection or clean pass, never a raw exception', async () => {
    for (const base of [mini().bytes, regular().bytes, regular(4).bytes]) {
      await fc.assert(fc.asyncProperty(
        fc.array(fc.tuple(fc.nat(Math.min(base.length, 6000) - 1), fc.integer({ min: 1, max: 255 })), { minLength: 1, maxLength: 4 }),
        async (edits) => {
          const bytes = base.slice();
          for (const [i, x] of edits) bytes[i] ^= x;
          const xl = spy();
          const r = await importWorkbook('a.xls', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e) => e);
          if (r === null) expect(xl.calls).toBe(1);
          else { expect(isImportError(r), String(r)).toBe(true); expect(xl.calls).toBe(0); }
        },
      ), { numRuns: 300, seed: 20261204 });
    }
  });
});

void FATSECT; void DIFSECT;
