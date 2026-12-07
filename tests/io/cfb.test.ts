// K5: adversarial acceptance tests for the legacy-XLS CFB/BIFF validator (independent of XLSX).
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { validateXls } from '../../src/io/cfb.ts';
import { BIFF_MAX_CELLS, BIFF_MAX_RECORDS } from '../../src/io/biff.ts';
import { importWorkbook, type SheetJsLike } from '../../src/io/importWorkbook.ts';
import { CFB_PREFLIGHT_LIMITS, InvalidArchive, LimitExceeded, UnsupportedFile, isImportError } from '../../src/io/limits.ts';
import { biff8Globals, biffWorkbook, buildCfbEx, workbookStream, type Layout } from './cfbBuilder.ts';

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

describe('CFB: CompObj parser metadata budget', () => {
  const fixture = (size: number) => buildCfbEx({ streams: [
    { name: 'Workbook', data: workbookStream(9000) },
    { name: 'CompObj', data: new Uint8Array(size) },
  ] }).bytes;
  it('accepts the exact 1 MiB CompObj boundary and rejects a larger stream before SheetJS', async () => {
    const atLimit = fixture(CFB_PREFLIGHT_LIMITS.maxCompObjStreamBytes);
    expect(validateXls(atLimit).biff).toBe('BIFF8');
    const parser = spy();
    const oversized = fixture(CFB_PREFLIGHT_LIMITS.maxCompObjStreamBytes + 1);
    const err = await importWorkbook('oversized-compobj.xls', oversized, parser, { trustedInAppReplica: true })
      .then(() => null, (error) => error);
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({
      stage: 'A',
      limit: 'cfb-compobj-stream',
      value: CFB_PREFLIGHT_LIMITS.maxCompObjStreamBytes + 1,
      max: CFB_PREFLIGHT_LIMITS.maxCompObjStreamBytes,
    });
    expect(parser.calls).toBe(0);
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
  it('FAT list entry out of bounds, duplicated, or marked free', () => {
    bad(mut(regular(), (d) => d.setUint32(76, 99999, true)), /out of bounds/);
    bad(mut(regular(), (d) => d.setUint32(76, ENDOFCHAIN, true)), /FAT sector list entry/);
    const b = regular();
    // Legacy but real Excel/POI files can leave the header-listed FAT sector as ENDOFCHAIN.
    expect(validateXls(mut(b, (d, l) => d.setUint32(l.fatEntryOffset(l.fatSectors[0]), ENDOFCHAIN, true))).biff).toBe('BIFF8');
    bad(mut(b, (d, l) => d.setUint32(l.fatEntryOffset(l.fatSectors[0]), FREESECT, true)), /neither marked FAT nor ENDOFCHAIN/);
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
    bad(mut(b, (d, l) => d.setUint32(dirOff(l, 1, L), NOSTREAM, true)), /unreachable/);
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
    // CFB v3 uses 32-bit stream sizes. Legacy writers sometimes left the high DWORD
    // uninitialized; MS-CFB 2.6.3 requires readers to ignore it.
    expect(validateXls(mut(b, (d, l) => d.setUint32(dirOff(l, 1, SIZE + 4), 0xdeadbeef, true))).biff).toBe('BIFF8');
    // CFB v4 uses a full 64-bit stream size; >4 GiB is outside this application's 25 MiB limit.
    bad(mut(regular(4), (d, l) => d.setUint32(dirOff(l, 1, SIZE + 4), 1, true)), /above 4 GB/);
  });
});

describe('CFB: stream selection (validator and SheetJS must see the same stream)', () => {
  const rename = (b: Built, idx: number, name: string) => mut(b, (d, l) => {
    const p = l.dirEntryOffset(idx);
    for (let i = 0; i < 32; i++) d.setUint16(p + i * 2, 0, true);
    for (let i = 0; i < name.length; i++) d.setUint16(p + i * 2, name.charCodeAt(i), true);
    d.setUint16(p + 64, (name.length + 1) * 2, true);
  });
  it('matches SheetJS selection when Workbook and Book coexist; rejects same-role duplicates', () => {
    // SheetJS selects the direct-root Workbook stream first and falls back to Book only if absent.
    const both = buildCfbEx({ streams: [
      { name: 'Workbook', data: workbookStream(9000) },
      { name: 'Book', data: workbookStream(9000) },
    ] });
    expect(validateXls(both.bytes).stream).toBe('Workbook');

    const duplicate = buildCfbEx({ streams: [
      { name: 'Workbook', data: workbookStream(9000) },
      { name: 'workbook', data: workbookStream(9000) },
    ] });
    bad(duplicate.bytes, /duplicate direct-root Workbook\/Book stream/);
  });
  it('ignores stale unallocated names but rejects an unallocated Workbook/Book shadow', () => {
    const b = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(9000) }] });
    expect(validateXls(mut(b, (d, l, by) => {
      const p = l.dirEntryOffset(3);
      'OldName'.split('').forEach((ch, i) => d.setUint16(p + i * 2, ch.charCodeAt(0), true));
      d.setUint16(p + 64, 16, true);
      by[p + 66] = 0;
    })).biff).toBe('BIFF8');
    bad(mut(b, (d, l, by) => {
      const p = l.dirEntryOffset(3);
      'Book'.split('').forEach((ch, i) => d.setUint16(p + i * 2, ch.charCodeAt(0), true));
      d.setUint16(p + 64, 10, true);
      by[p + 66] = 0;
    }), /unallocated Workbook\/Book directory entry/);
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

describe('CFB: MS-CFB 2.6.4 sibling trees and 2.3 free-sector bookkeeping', () => {
  const three = (): Built => buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(9000) }, { name: 'Other', data: new Uint8Array(100) }, { name: 'Zzzzz', data: new Uint8Array(100) }] });
  const color = (l: Layout, i: number) => l.dirEntryOffset(i) + 67;
  const rename = (b: Built, idx: number, name: string) => mut(b, (d, l) => {
    const p = l.dirEntryOffset(idx);
    for (let i = 0; i < 32; i++) d.setUint16(p + i * 2, 0, true);
    for (let i = 0; i < name.length; i++) d.setUint16(p + i * 2, name.charCodeAt(i), true);
    d.setUint16(p + 64, (name.length + 1) * 2, true);
  });
  it('valid: red children under a black root, and length-before-alphabet ordering', () => {
    const b = three(); // Workbook(1) root; Other(2) left; Zzzzz(3) right of Other
    expect(validateXls(b.bytes).biff).toBe('BIFF8');
    expect(validateXls(mut(b, (_d, l, by) => { by[color(l, 2)] = 0; })).biff).toBe('BIFF8');
    const short = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(9000) }, { name: 'Zzz', data: new Uint8Array(100) }] });
    expect(validateXls(short.bytes).biff).toBe('BIFF8'); // 'Zzz' sorts before 'Workbook' because it is shorter
  });
  it('rejects an invalid colour byte but accepts a red sibling-tree root', () => {
    const b = two();
    bad(mut(b, (_d, l, by) => { by[color(l, 2)] = 2; }), /color flag/);
    expect(validateXls(mut(b, (_d, l, by) => { by[color(l, 1)] = 0; })).biff).toBe('BIFF8');
  });
  it('accepts red/black colour imbalance when topology and name ordering remain valid', () => {
    expect(validateXls(mut(three(), (_d, l, by) => { by[color(l, 1)] = 0; by[color(l, 2)] = 0; by[color(l, 3)] = 0; })).biff).toBe('BIFF8');
  });
  it('rejects wrong order: a longer name on the left, a shorter name on the right (length first)', () => {
    const b = two(); // Workbook(1) with Other(2) as its left child
    bad(mut(b, (d, l) => { d.setUint32(dirOff(l, 1, L), NOSTREAM, true); d.setUint32(dirOff(l, 1, R), 2, true); }), /not greater than entry 1/);
    const z = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(9000) }, { name: 'Zzz', data: new Uint8Array(100) }] });
    bad(mut(z, (d, l) => { d.setUint32(dirOff(l, 1, L), NOSTREAM, true); d.setUint32(dirOff(l, 1, R), 2, true); }), /not greater than entry 1/);
  });
  it('rejects a descendant that violates an ancestor bound, and case-variant duplicate siblings', () => {
    // Zzzzz(3) under Other(2).right is fine; hang it under Other.left instead: Zzzzz < Other is false.
    bad(mut(three(), (d, l) => { d.setUint32(dirOff(l, 2, R), NOSTREAM, true); d.setUint32(dirOff(l, 2, L), 3, true); }), /not less than entry 2/);
    bad(rename(three(), 3, 'oTHER'), /order or duplicate/);
  });
  it('rejects a node shared by two sibling trees', () => {
    const b = buildCfbEx({ streams: [{ name: 'Dir', data: new Uint8Array(0) }, { name: 'Workbook', data: workbookStream(9000) }] });
    bad(mut(b, (d, l, by) => { by[l.dirEntryOffset(1) + 66] = 1; d.setUint32(dirOff(l, 1, C), 2, true); }), /referenced twice/);
  });
  it('rejects an unclaimed sector that is not FREESECT, and a non-free FAT slot past the last sector', () => {
    const pad = buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(9000) }], fatPad: 3 });
    expect(validateXls(pad.bytes).biff).toBe('BIFF8');
    const unclaimed = pad.layout.totalSectors - 1;
    bad(mut(pad, (d, l) => d.setUint32(l.fatEntryOffset(unclaimed), FATSECT, true)), /not part of any chain/);
    bad(mut(pad, (d, l) => d.setUint32(l.fatEntryOffset(unclaimed), 0, true)), /not part of any chain/);
    expect(pad.layout.totalSectors).toBeLessThan(128);
    bad(mut(pad, (d, l) => d.setUint32(l.fatEntryOffset(pad.layout.totalSectors), 5, true)), /beyond the last sector/);
    // Deviation kept for SheetJS-written XLS (our PHE replica): ENDOFCHAIN in an unused slot is tolerated.
    expect(validateXls(mut(pad, (d, l) => d.setUint32(l.fatEntryOffset(pad.layout.totalSectors), ENDOFCHAIN, true))).biff).toBe('BIFF8');
    expect(validateXls(mut(pad, (d, l) => d.setUint32(l.fatEntryOffset(unclaimed), ENDOFCHAIN, true))).biff).toBe('BIFF8');
  });
});

describe('BIFF: BoundSheet sheet references (MS-XLS 2.4.28)', () => {
  type W = ReturnType<typeof biffWorkbook>;
  const xls = (data: Uint8Array) => buildCfbEx({ streams: [{ name: 'Workbook', data }] }).bytes;
  const edit = (w: W, f: (b: Uint8Array, dv: DataView) => void, cut?: number): Uint8Array => {
    const b = w.data.slice(); f(b, new DataView(b.buffer));
    return xls(cut === undefined ? b : b.subarray(0, cut));
  };
  const two = () => biffWorkbook(0x0600, [{ name: 'Data' }, { name: 'Chart', dt: 2 }]);
  const body = (w: W, i: number) => w.bound[i] + 4; // first byte of the BoundSheet body
  it('valid: worksheet + chart sheet (BIFF8) and a BIFF5 workbook', () => {
    expect(validateXls(xls(two().data)).biff).toBe('BIFF8');
    expect(validateXls(xls(biffWorkbook(0x0500, [{ name: 'Old' }, { name: 'Two' }]).data)).biff).toBe('BIFF5');
  });

  it('accepts the legacy 8-byte BIFF8 BOF form and rejects mismatched or unsupported BOF lengths', () => {
    const short = biffWorkbook(0x0600, [{ name: 'Data' }], [], 8);
    expect(validateXls(xls(short.data)).biff).toBe('BIFF8');

    const biff8 = biffWorkbook(0x0600, [{ name: 'Data' }]);
    const biff5 = biffWorkbook(0x0500, [{ name: 'Old' }]);
    const mismatch8 = biff8.data.slice(); new DataView(mismatch8.buffer).setUint16(2, 12, true);
    const mismatch5 = biff5.data.slice(); new DataView(mismatch5.buffer).setUint16(2, 16, true);
    bad(xls(mismatch8), /BOF record length/);
    bad(xls(mismatch5), /BOF record length/);

    // The workbook BOF is 8 bytes, so a sheet BOF with a 16-byte body must not be accepted.
    const mixed = short.data.slice();
    const sheetAt = short.subs[0];
    new DataView(mixed.buffer).setUint16(sheetAt + 2, 16, true);
    bad(xls(mixed), /BOF record length/);
  });

  it('caps BoundSheet references before any per-sheet allocation', () => {
    const sheets = Array.from({ length: 51 }, (_, i) => ({ name: `S${i}` }));
    let err: unknown;
    try { validateXls(xls(biffWorkbook(0x0600, sheets).data)); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({ stage: 'A', limit: 'sheets', max: 50 });
  });

  it('rejects one-cell MULRK and MULBLANK runs and invalid column end points', () => {
    const rec = (id: number, body: number[]) => [id & 255, (id >>> 8) & 255, body.length & 255, body.length >>> 8, ...body];
    const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
    const oneRk = biffWorkbook(0x0600, [{ name: 'Data', records: rec(0x00bd, [...le16(0), ...le16(1), ...new Array(6).fill(0), ...le16(1)]) }]);
    const oneBlank = biffWorkbook(0x0600, [{ name: 'Data', records: rec(0x00be, [...le16(0), ...le16(1), ...le16(0), ...le16(1)]) }]);
    const outOfRange = biffWorkbook(0x0600, [{ name: 'Data', records: rec(0x00bd, [...le16(0), ...le16(255), ...new Array(12).fill(0), ...le16(256)]) }]);
    expect(() => validateXls(xls(oneRk.data))).toThrow(/invalid MULRK record length/);
    expect(() => validateXls(xls(oneBlank.data))).toThrow(/invalid MULBLANK record length/);
    expect(() => validateXls(xls(outOfRange.data))).toThrow(/MULRK column span/);
  });
  it('a workbook with a worksheet containing an embedded chart substream is accepted', () => {
    const w = biffWorkbook();
    const bof = (dt: number) => [0x09, 0x08, 16, 0, 0, 6, dt, 0, 5, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0];
    const eof = [0x0a, 0, 0, 0];
    const d = new Uint8Array([...w.data.subarray(0, w.globalsEnd), ...bof(0x10), ...bof(0x20), ...eof, ...eof]);
    expect(validateXls(xls(d)).biff).toBe('BIFF8');
  });
  it('rejects no BoundSheet, bad record lengths, name fields and hidden state', () => {
    bad(buildCfbEx({ streams: [{ name: 'Workbook', data: biffWorkbook(0x0600, []).data }] }).bytes, /no BoundSheet/);
    bad(edit(two(), (b) => { b[body(two(), 0) + 6] = 0; }), /name length 0/);
    bad(edit(two(), (b) => { b[body(two(), 0) + 6] = 32; }), /name length 32/);
    bad(edit(two(), (b) => { b[body(two(), 0) + 6] = 3; }), /does not fill its record/);
    bad(edit(two(), (b) => { b[body(two(), 0) + 7] = 2; }), /name flags/);
    bad(edit(two(), (b) => { b[body(two(), 0) + 4] = 3; }), /hidden state/);
    bad(edit(two(), (b) => { b[body(two(), 0) + 5] = 3; }), /sheet type 3/);
    bad(edit(two(), (b) => { b[body(two(), 0) + 8] = 0x3a; }), /forbidden character/); // ':'
    bad(edit(two(), (b) => { b[body(two(), 0) + 8] = 0x27; }), /forbidden character/); // leading '
    bad(edit(two(), (b) => { b[body(two(), 0) + 8] = 0x00; }), /forbidden character/);
    bad(edit(two(), (b) => { 'cHART'.split('').forEach((c, i) => { b[body(two(), 0) + 8 + i] = c.charCodeAt(0); }); b[body(two(), 0) + 6] = 5; }), /does not fill|duplicate sheet name/);
    const dup = biffWorkbook(0x0600, [{ name: 'Data' }, { name: 'dATA' }]);
    bad(xls(dup.data), /duplicate sheet name/);
    const biff5 = biffWorkbook(0x0500, [{ name: 'Old' }]);
    bad(edit(biff5, (b) => { b[body(biff5, 0) + 6] = 9; }), /does not fill its record/);
  });
  it('macro and VBA sheet types are unsupported, not guessed', () => {
    bad(edit(two(), (b) => { b[body(two(), 0) + 5] = 1; }), /Macro and VBA/, UnsupportedFile);
    bad(edit(two(), (b) => { b[body(two(), 0) + 5] = 6; }), /Macro and VBA/, UnsupportedFile);
  });
  it('rejects duplicate, out-of-range, inside-globals and non-BOF offsets', () => {
    const w = two();
    const setPos = (i: number, v: number) => edit(w, (_b, dv) => dv.setUint32(body(w, i), v, true));
    bad(setPos(1, w.subs[0]), /share the offset/);
    bad(setPos(0, w.data.length), /outside the sheet area/);
    bad(setPos(0, 0xffffffff), /outside the sheet area/);
    bad(setPos(0, 0), /outside the sheet area/);
    bad(setPos(0, w.globalsEnd - 4), /outside the sheet area/);
    bad(setPos(0, w.subs[0] + 2), /does not point at a BOF/);
    bad(setPos(0, w.subs[0] + 20), /does not point at a BOF/); // lands on the substream's EOF record
  });
  it('rejects overlapping substreams (a sheet pointing at another sheet\'s embedded BOF)', () => {
    const w = biffWorkbook(0x0600, [{ name: 'A' }, { name: 'B', dt: 2 }]);
    const bof = (dt: number) => [0x09, 0x08, 16, 0, 0, 6, dt, 0, 5, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0];
    const eof = [0x0a, 0, 0, 0];
    const d = new Uint8Array([...w.data.subarray(0, w.globalsEnd), ...bof(0x10), ...bof(0x20), ...eof, ...eof]);
    const dv = new DataView(d.buffer);
    dv.setUint32(body(w, 1), w.subs[0] + 20, true); // B -> the chart BOF nested in A
    bad(xls(d), /overlap/);
  });
  it('rejects mismatched BOF types and a BOF version that differs from the workbook', () => {
    bad(xls(biffWorkbook(0x0600, [{ name: 'A', bofDt: 0x20 }]).data), /does not match its BoundSheet type/);
    bad(xls(biffWorkbook(0x0600, [{ name: 'A', dt: 2, bofDt: 0x10 }]).data), /does not match its BoundSheet type/);
    bad(xls(biffWorkbook(0x0600, [{ name: 'A', bofDt: 0x05 }]).data), /does not match its BoundSheet type/);
    const w = two();
    bad(edit(w, (b) => { b[w.subs[1] + 4] = 0x00; b[w.subs[1] + 5] = 0x05; }), /BOF version differs/);
    bad(edit(w, (b) => { b[w.subs[0] + 2] = 8; }), /BOF record length/);
  });
  it('rejects truncated or unterminated sheet substreams', () => {
    const w = two();
    bad(edit(w, () => undefined, w.data.length - 4), /no EOF|outside the sheet area/); // last substream loses its EOF
    bad(edit(w, () => undefined, w.subs[1] + 10), /overruns|no EOF/); // cut inside the BOF
    bad(edit(w, () => undefined, w.subs[1]), /outside the sheet area/); // second sheet entirely missing
    bad(edit(w, (b) => { b[w.subs[0] + 22] = 4; }), /EOF record with a body|overruns/);
    const nest = (b: Uint8Array) => { b[w.subs[0] + 24 - 4] = 0x09; b[w.subs[0] + 24 - 3] = 0x08; }; // EOF -> unmatched BOF
    bad(edit(w, nest), /BOF record length|overruns|no EOF|does not match/);
  });
});


describe('BIFF: worksheet resource and semantic preflight', () => {
  const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
  const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
  const record = (id: number, body: number[]) => [id & 255, (id >>> 8) & 255, ...le16(body.length), ...body];
  const cell = (id: number, row: number, col: number, tail: number[] = []) =>
    record(id, [...le16(row), ...le16(col), 0, 0, ...tail]);
  const dimensions8 = (rowFirst: number, rowLast: number, colFirst: number, colLast: number) =>
    record(0x0200, [...le32(rowFirst), ...le32(rowLast), ...le16(colFirst), ...le16(colLast), 0, 0]);
  const dimensions5 = (rowFirst: number, rowLast: number, colFirst: number, colLast: number) =>
    record(0x0200, [...le16(rowFirst), ...le16(rowLast), ...le16(colFirst), ...le16(colLast), 0, 0]);
  const xls = (records: number[], version = 0x0600, globalRecords: number[] = []) =>
    buildCfbEx({ streams: [{ name: 'Workbook', data: biffWorkbook(version, [{ name: 'Data', records }], globalRecords).data }] }).bytes;

  it('accepts a valid SST CONTINUE chain and rejects CONTINUE after a fixed-length global record', () => {
    const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
    const continuedString = record(0x00fc, [...le32(1), ...le32(1), ...le16(2), 0, 65]);
    const continuation = record(0x003c, [0, 66]);
    expect(validateXls(xls([], 0x0600, [...continuedString, ...continuation])).biff).toBe('BIFF8');

    const fixedLength = record(0x0042, [0xb0, 0x04]);
    expect(() => validateXls(xls([], 0x0600, [...fixedLength, ...continuation]))).toThrow(/non-continuable/);
    const orphan = biffWorkbook(0x0600, [], continuation);
    const bytes = buildCfbEx({ streams: [{ name: 'Workbook', data: orphan.data }] }).bytes;
    expect(() => validateXls(bytes)).toThrow(/orphan CONTINUE/);
  });

  it('applies the correct per-version BIFF record-size ceiling', () => {
    const oversized5 = record(0x0042, new Array(2081).fill(0));
    const oversized8 = record(0x0042, new Array(8225).fill(0));
    expect(() => validateXls(xls([], 0x0500, oversized5))).toThrow(/exceeds the BIFF maximum/);
    expect(() => validateXls(xls([], 0x0600, oversized8))).toThrow(/exceeds the BIFF maximum/);
  });

  it('enforces the BIFF5 16,384-row limit separately from BIFF8', () => {
    const biff5Cell = cell(0x0203, 16_384, 0, new Array(8).fill(0));
    expect(() => validateXls(xls(biff5Cell, 0x0500))).toThrow(/exceeds this BIFF version limit 16383/);
    const biff8Cell = cell(0x0203, 65_535, 0, new Array(8).fill(0));
    expect(validateXls(xls(biff8Cell, 0x0600)).biff).toBe('BIFF8');
  });

  it('accepts standard and extended BIFF8/BIFF5 DIMENSIONS payloads and normal cell records', () => {
    const biff8 = [
      ...dimensions8(0, 10, 0, 4),
      ...record(0x0208, [...le16(3), ...le16(0), ...le16(4), ...new Array(10).fill(0)]),
      ...cell(0x0203, 3, 0, new Array(8).fill(0)),
      ...cell(0x0006, 3, 1, new Array(16).fill(0)),
      ...cell(0x00fd, 3, 2, [...le32(0)]),
    ];
    const sst = record(0x00fc, [...le32(1), ...le32(1)]);
    expect(validateXls(xls(biff8, 0x0600, sst)).biff).toBe('BIFF8');
    const extended8 = [...dimensions8(0, 10, 0, 4).slice(0, 4), ...dimensions8(0, 10, 0, 4).slice(4), 0, 0];
    expect(validateXls(xls(extended8, 0x0600)).biff).toBe('BIFF8');
    const biff5 = [...dimensions5(0, 5, 0, 3), ...cell(0x0203, 1, 1, new Array(8).fill(0))];
    expect(validateXls(xls(biff5, 0x0500)).biff).toBe('BIFF5');
    const extended5 = [...dimensions5(0, 5, 0, 3).slice(0, 4), ...dimensions5(0, 5, 0, 3).slice(4), 0, 0];
    expect(validateXls(xls(extended5, 0x0500)).biff).toBe('BIFF5');
  });

  it('rejects invalid dimensions, BIFF row/column indices and malformed row records', () => {
    expect(() => validateXls(xls(dimensions8(4, 3, 0, 2)))).toThrow(/invalid DIMENSIONS bounds/);
    expect(() => validateXls(xls(dimensions8(0, 65_537, 0, 2)))).toThrow(/invalid DIMENSIONS bounds/);
    expect(() => validateXls(xls(dimensions8(0, 2, 0, 257)))).toThrow(/invalid DIMENSIONS bounds/);
    const shortDimensions = [...dimensions8(0, 2, 0, 2).slice(0, 4), ...dimensions8(0, 2, 0, 2).slice(4, -2)];
    expect(() => validateXls(xls(shortDimensions))).toThrow(/invalid DIMENSIONS record length/);
    expect(() => validateXls(xls(cell(0x0203, 0, 256, new Array(8).fill(0))))).toThrow(/cell range.*exceeds BIFF bounds/);
    expect(() => validateXls(xls(record(0x0208, [...le16(1), ...le16(0), ...le16(257), ...new Array(10).fill(0)])))).toThrow(/invalid ROW column bounds/);
  });

  it('validates MULRK and MULBLANK spans and counts all represented cells', () => {
    const mulrk = record(0x00bd, [
      ...le16(4), ...le16(2),
      0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0,
      ...le16(3),
    ]);
    const mulblank = record(0x00be, [...le16(5), ...le16(0), 0, 0, 0, 0, ...le16(1)]);
    expect(validateXls(xls([...mulrk, ...mulblank])).biff).toBe('BIFF8');
    const malformed = record(0x00bd, [...le16(4), ...le16(2), ...new Array(12).fill(0), ...le16(4)]);
    expect(() => validateXls(xls(malformed))).toThrow(/MULRK column span/);
    const malformedBlank = record(0x00be, [...le16(5), ...le16(0), 0, 0, 0, 0, ...le16(3)]);
    expect(() => validateXls(xls(malformedBlank))).toThrow(/MULBLANK column span/);
  });

  it('rejects duplicate cell coordinates and bounds shared/array-formula ranges', () => {
    expect(() => validateXls(xls([...cell(0x0203, 7, 2, new Array(8).fill(0)), ...cell(0x0201, 7, 2)]))).toThrow(/duplicate cell record/);
    const arrayTooLarge = record(0x0221, [...le16(0), ...le16(5000), 0, 255, 0, 0]);
    expect(() => validateXls(xls(arrayTooLarge))).toThrow(LimitExceeded);
    const shared = record(0x04bc, [...le16(0), ...le16(3), 0, 3, 0, 0]);
    expect(validateXls(xls(shared)).biff).toBe('BIFF8');
  });

  it('rejects out-of-range LABELSST indexes and excessive SST string counts', () => {
    const sst = record(0x00fc, [...le32(2), ...le32(1)]);
    const badIndex = cell(0x00fd, 0, 0, [...le32(1)]);
    expect(() => validateXls(xls(badIndex, 0x0600, sst))).toThrow(/shared-string index/);
    expect(() => validateXls(xls([], 0x0600, record(0x00fc, [...le32(200_001), ...le32(200_001)])))).toThrow(LimitExceeded);
    expect(() => validateXls(xls(cell(0x00fd, 0, 0, [...le32(0)])))).toThrow(/SST record/);
  });

  it('rejects more than 262,144 worksheet cells before SheetJS', () => {
    const records: number[] = [];
    for (let row = 0; row < 1954; row++) {
      const body = [...le16(row), ...le16(0)];
      for (let col = 0; col < 256; col++) body.push(0, 0);
      body.push(...le16(255));
      records.push(...record(0x00be, body));
    }
    let err: unknown;
    try { validateXls(xls(records)); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({ stage: 'A', limit: 'biff-cell-records', max: BIFF_MAX_CELLS });
    expect((err as LimitExceeded).value).toBeGreaterThan(BIFF_MAX_CELLS);
  });

  it('rejects a sparse far-away cell whose dense allocation exceeds the configured BIFF ceiling without relying on DIMENSIONS', () => {
    const farCell = cell(0x0203, 5_000, 255, new Array(8).fill(0));
    let err: unknown;
    try { validateXls(xls(farCell)); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({ stage: 'A', limit: 'biff-dense-slots', max: 335_536 });
    expect((err as LimitExceeded).value).toBeGreaterThan(335_536);
  });

  it('accepts the exact 335,536 BIFF row-metadata footprint and rejects the next row before SheetJS', async () => {
    const row = (index: number) => record(0x0208, [...le16(index), ...le16(0), ...le16(0), ...le16(255), ...new Array(8).fill(0)]);
    const makeWorkbook = (rowIndexes: number[]) => {
      const sheets = rowIndexes.map((index, i) => ({ name: 'S' + i, records: row(index) }));
      return buildCfbEx({ streams: [{ name: 'Workbook', data: biffWorkbook(0x0600, sheets).data }] }).bytes;
    };
    const atLimit = [...new Array(5).fill(65_535), 7_855];
    expect(validateXls(makeWorkbook(atLimit)).biff).toBe('BIFF8');
    const parser = spy();
    const err = await importWorkbook('row-metadata.xls', makeWorkbook([...atLimit, 0]), parser, { trustedInAppReplica: true })
      .then(() => null, (error) => error);
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({ stage: 'A', limit: 'biff-dense-slots', value: 335_537, max: 335_536 });
    expect(parser.calls).toBe(0);
  });

  it('enforces the measured BIFF record budget at the boundary before SheetJS', async () => {
    const recordFlood = (count: number): Uint8Array => {
      const base = biffWorkbook(0x0600, [{ name: 'Data' }]).data;
      const records = new Uint8Array(count * 4);
      const view = new DataView(records.buffer);
      for (let i = 0; i < count; i++) {
        view.setUint16(i * 4, 0xffff, true); // unknown, zero-length records retained by SheetJS
      }
      const prefix = base.subarray(0, base.length - 4);
      const out = new Uint8Array(prefix.length + records.length + 4);
      out.set(prefix);
      out.set(records, prefix.length);
      out.set(base.subarray(base.length - 4), prefix.length + records.length);
      return buildCfbEx({ streams: [{ name: 'Workbook', data: out }] }).bytes;
    };

    // The minimal fixture has six framing records outside the injected run.
    expect(validateXls(recordFlood(BIFF_MAX_RECORDS - 6)).biff).toBe('BIFF8');

    const parser = spy();
    const overBudget = recordFlood(BIFF_MAX_RECORDS - 5);
    const err = await importWorkbook('record-heavy.xls', overBudget, parser, { trustedInAppReplica: true })
      .then(() => null, (error) => error);
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({
      stage: 'A',
      limit: 'biff-records',
      value: BIFF_MAX_RECORDS + 1,
      max: BIFF_MAX_RECORDS,
    });
    expect(parser.calls).toBe(0);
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
  it('valid user XLS passes the same CFB/BIFF gates before reaching SheetJS', async () => {
    const xl = spy();
    const { model } = await importWorkbook('a.xls', regular().bytes, xl);
    expect(model.container).toBe('xls');
    expect(xl.calls).toBe(1);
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
