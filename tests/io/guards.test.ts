// Stage-A adversarial fixtures (task 5.2). Every case must be rejected before SheetJS.
import { describe, it, expect } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { stageA } from '../../src/io/guards.ts';
import { preflightZip } from '../../src/io/zipStructure.ts';
import { InvalidArchive, LimitExceeded } from '../../src/io/limits.ts';
import { normalizeEntryName } from '../../src/io/zipNames.ts';
import { buildZip, minimalXlsxEntries, type EntrySpec } from './zipBuilder.ts';

const valid = () => buildZip(minimalXlsxEntries());
async function rejects(bytes: Uint8Array, cls: typeof InvalidArchive | typeof LimitExceeded, re?: RegExp) {
  const p = stageA(bytes);
  await expect(p).rejects.toBeInstanceOf(cls);
  if (re) await expect(stageA(bytes)).rejects.toThrow(re);
}

describe('Stage A: valid archives', () => {
  it('accepts a minimal XLSX package and keeps only manifest parts', async () => {
    const r = await stageA(valid());
    expect(r.structure.entries).toHaveLength(5);
    expect([...r.manifests.keys()].sort()).toEqual(['[content_types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/workbook.xml']);
    expect(r.retainedPayloadBytes).toBeLessThan(4096);
  });
  it('accepts both data-descriptor forms and directory entries', async () => {
    const bytes = buildZip(minimalXlsxEntries([
      { name: 'xl/media/', data: '' },
      { name: 'docProps/a.bin', data: 'x'.repeat(5000), descriptor: 'sig' },
      { name: 'docProps/b.bin', data: 'y'.repeat(5000), descriptor: 'nosig' },
    ]));
    await expect(stageA(bytes)).resolves.toBeTruthy();
  });
});

describe('Stage A: ZIP64, multi-disk and EOCD', () => {
  it('rejects a ZIP64 locator', () => rejects(buildZip(minimalXlsxEntries(), { zip64Locator: true }), InvalidArchive, /ZIP64/));
  it('rejects ZIP64 sentinels in the EOCD', () => rejects(buildZip(minimalXlsxEntries(), { eocd: { total: 0xffff } }), InvalidArchive));
  it('rejects a ZIP64 extra field', () => {
    const extra = new Uint8Array([0x01, 0x00, 0x08, 0x00, 1, 0, 0, 0, 0, 0, 0, 0]);
    return rejects(buildZip(minimalXlsxEntries([{ name: 'x.bin', data: 'a', central: { extra } }])), InvalidArchive, /ZIP64/);
  });
  it('rejects ZIP64 size sentinels in a central record', () =>
    rejects(buildZip(minimalXlsxEntries([{ name: 'x.bin', data: 'a', central: { uncomp: 0xffffffff } }])), InvalidArchive, /ZIP64/));
  it('rejects multi-disk archives', () => rejects(buildZip(minimalXlsxEntries(), { eocd: { disk: 1 } }), InvalidArchive, /multi-disk/));
  it('rejects truncated archives and prepended data', async () => {
    const v = valid();
    await rejects(v.subarray(0, v.length - 30), InvalidArchive);
    await rejects(buildZip(minimalXlsxEntries(), { prepend: new Uint8Array(10) }), InvalidArchive);
  });
});

describe('Stage A: limits', () => {
  it('rejects more than 10,000 entries before inflating', async () => {
    const many: EntrySpec[] = Array.from({ length: 10_001 }, (_, i) => ({ name: `d/${i}`, data: '', method: 0 }));
    const err = await stageA(buildZip(many)).catch((e) => e);
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({ stage: 'A', limit: 'zip-entries', value: 10_001, max: 10_000 });
  });
  it('rejects a central directory over 10 MB', async () => {
    const longName = (i: number) => `n${i}/${'a'.repeat(65_000)}`;
    const big: EntrySpec[] = Array.from({ length: 170 }, (_, i) => ({ name: longName(i), data: '', method: 0 }));
    const err = await stageA(buildZip(big)).catch((e) => e);
    expect(err).toMatchObject({ limit: 'central-directory-size' });
  });
  it('rejects declared per-entry and aggregate sizes over 200 MB', async () => {
    const one = buildZip(minimalXlsxEntries([{ name: 'big.xml', data: 'a', central: { uncomp: 200 * 1024 * 1024 + 1 }, local: { uncomp: 200 * 1024 * 1024 + 1 } }]));
    expect(await stageA(one).catch((e) => e)).toMatchObject({ limit: 'entry-declared-size' });
    const half = 150 * 1024 * 1024;
    const two = buildZip([{ name: 'a', data: 'a', central: { uncomp: half }, local: { uncomp: half } }, { name: 'b', data: 'b', central: { uncomp: half }, local: { uncomp: half } }]);
    expect(await stageA(two).catch((e) => e)).toMatchObject({ limit: 'total-declared-size' });
  });
  it('rejects more than 50 worksheet parts', async () => {
    const sheets: EntrySpec[] = Array.from({ length: 51 }, (_, i) => ({ name: `xl/worksheets/s${i}.xml`, data: '<w/>' }));
    expect(await stageA(buildZip(sheets)).catch((e) => e)).toMatchObject({ limit: 'worksheet-parts' });
  });
  it('rejects files over 25 MB', async () => {
    const big = new Uint8Array(25 * 1024 * 1024 + 1);
    expect(await stageA(big).catch((e) => e)).toMatchObject({ limit: 'file-size' });
  });
  it('aborts streaming as soon as an actual byte budget is exceeded (bomb), keeping nothing', async () => {
    const payload = new Uint8Array(4 * 1024 * 1024); // 4 MB of zeros compresses to a few KB
    const bomb = buildZip(minimalXlsxEntries([{ name: 'xl/sharedStrings.bin', data: payload }]));
    const err = await stageA(bomb, { lowerActualBudget: { entry: 1024 * 1024 } }).catch((e) => e);
    expect(err).toMatchObject({ stage: 'A', limit: 'entry-actual-size' });
    const err2 = await stageA(bomb, { lowerActualBudget: { total: 2 * 1024 * 1024 } }).catch((e) => e);
    expect(err2).toMatchObject({ stage: 'A', limit: 'total-actual-size' });
  });
  it('rejects a stream that inflates beyond its declared size', async () => {
    const data = new Uint8Array(100_000);
    const lie = buildZip(minimalXlsxEntries([{ name: 'xl/x.xml', data, central: { uncomp: 1000 }, local: { uncomp: 1000 } }]));
    await rejects(lie, InvalidArchive);
  });
});

describe('Stage A: integrity', () => {
  it('rejects malformed deflate data', () => {
    const garbage = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x00, 0x13, 0x37]);
    return rejects(buildZip(minimalXlsxEntries([{ name: 'xl/x.xml', data: 'hello world', rawCompressed: garbage }])), InvalidArchive);
  });
  it('rejects a truncated deflate stream', () => {
    const full = new Uint8Array(deflateRawSync(new TextEncoder().encode('z'.repeat(10_000))));
    return rejects(buildZip(minimalXlsxEntries([{ name: 'xl/x.xml', data: 'z'.repeat(10_000), rawCompressed: full.subarray(0, full.length - 3) }])), InvalidArchive);
  });
  it('rejects a CRC-32 mismatch (consistent headers, wrong CRC)', () =>
    rejects(buildZip(minimalXlsxEntries([{ name: 'xl/x.xml', data: 'abc', central: { crc: 1234 }, local: { crc: 1234 } }])), InvalidArchive));
  it('rejects local-header disagreement (name, method, sizes, flags)', async () => {
    await rejects(buildZip(minimalXlsxEntries([{ name: 'xl/x.xml', data: 'abc', local: { nameBytes: new TextEncoder().encode('xl/y.xml') } }])), InvalidArchive, /local header/);
    await rejects(buildZip(minimalXlsxEntries([{ name: 'xl/x.xml', data: 'abc', local: { method: 0 } }])), InvalidArchive, /local header/);
    await rejects(buildZip(minimalXlsxEntries([{ name: 'xl/x.xml', data: 'abc', local: { uncomp: 4 } }])), InvalidArchive, /local header/);
    await rejects(buildZip(minimalXlsxEntries([{ name: 'xl/x.xml', data: 'abc', local: { flags: 0x0800 | 0x0002 } }])), InvalidArchive, /local header/);
  });
  it('rejects data-descriptor mismatch with and without signature', async () => {
    await rejects(buildZip(minimalXlsxEntries([{ name: 'xl/x.xml', data: 'abc', descriptor: 'sig', desc: { crc: 1 } }])), InvalidArchive, /descriptor/);
    await rejects(buildZip(minimalXlsxEntries([{ name: 'xl/x.xml', data: 'abc', descriptor: 'nosig', desc: { uncomp: 99 } }])), InvalidArchive, /descriptor/);
  });
  it('rejects overlapping entries (a second local header inside stored data)', () => {
    const inner = buildZip([{ name: 'xl/inner.xml', data: 'secret', method: 0 }]);
    const innerLocal = inner.subarray(0, 30 + 'xl/inner.xml'.length + 6);
    const entries = minimalXlsxEntries([{ name: 'xl/outer.bin', data: innerLocal, method: 0 }]);
    const zip = buildZip(entries);
    // Point a new central record at the local header embedded inside xl/outer.bin's data.
    const outerDataOffset = (() => { const s = preflightZip(zip).entries.find((e) => e.name === 'xl/outer.bin')!; return s.dataOffset; })();
    const withOverlap = buildZip([...entries, { name: 'xl/inner.xml', data: 'secret', method: 0, central: { offset: outerDataOffset } }]);
    return rejects(withOverlap, InvalidArchive, /overlap|local header/);
  });
  it('rejects overlap involving a directory entry', () => {
    const dirHeader = buildZip([{ name: 'xl/d/', data: '', method: 0 }]).subarray(0, 30 + 5);
    const entries = minimalXlsxEntries([{ name: 'xl/outer.bin', data: dirHeader, method: 0 }]);
    const off = preflightZip(buildZip(entries)).entries.find((e) => e.name === 'xl/outer.bin')!.dataOffset;
    return rejects(buildZip([...entries, { name: 'xl/d/', data: '', method: 0, central: { offset: off } }]), InvalidArchive, /overlap/);
  });
  it('rejects directory entries with data or a data-descriptor flag', async () => {
    await rejects(buildZip(minimalXlsxEntries([{ name: 'xl/d/', data: 'x', method: 0 }])), InvalidArchive, /directory/);
    await rejects(buildZip(minimalXlsxEntries([{ name: 'xl/d/', data: '', method: 0, descriptor: 'sig' }])), InvalidArchive, /directory/);
  });
  it('rejects encrypted entries and unknown compression methods', async () => {
    await rejects(buildZip(minimalXlsxEntries([{ name: 'a', data: 'x', central: { flags: 0x0801 }, local: { flags: 0x0801 } }])), InvalidArchive, /encrypted/);
    await rejects(buildZip(minimalXlsxEntries([{ name: 'a', data: 'x', central: { method: 12 }, local: { method: 12 } }])), InvalidArchive, /compression/);
  });
});

describe('Stage A: names', () => {
  const dup = (a: string, b: string) => buildZip(minimalXlsxEntries([{ name: a, data: '1' }, { name: b, data: '2' }]));
  it('rejects exact duplicate names', () => rejects(dup('xl/a.xml', 'xl/a.xml'), InvalidArchive, /duplicate/));
  it('rejects case-insensitive duplicates', () => rejects(dup('xl/a.xml', 'XL/A.XML'), InvalidArchive, /duplicate/));
  it('rejects multi-code-point folds (sharp s)', async () => {
    await rejects(dup('xl/straße.xml', 'xl/STRASSE.xml'), InvalidArchive, /duplicate/);
    await rejects(dup('xl/ẞ.xml', 'xl/ss.xml'), InvalidArchive, /duplicate/);
  });
  it('rejects sigma variants', async () => {
    await rejects(dup('xl/ς.xml', 'xl/σ.xml'), InvalidArchive, /duplicate/);
    await rejects(dup('xl/Σ.xml', 'xl/ς.xml'), InvalidArchive, /duplicate/);
  });
  it('rejects canonically equivalent combining sequences', () =>
    rejects(dup('xl/café.xml', 'xl/café.xml'), InvalidArchive, /duplicate/));
  it('normalizes with the pinned NFC -> case fold -> NFC mapping', () => {
    expect(normalizeEntryName('Straße')).toBe('strasse');
    expect(normalizeEntryName('ﬁ')).toBe('fi');
    expect(normalizeEntryName('ᏸ')).toBe('Ᏸ'); // Cherokee folds to upper case
    expect(normalizeEntryName('İ')).toBe('i̇'); // default (non-Turkic) mapping
  });
  it('rejects traversal and unsafe names', async () => {
    for (const n of ['../evil.xml', 'xl/../../evil.xml', '/abs.xml', 'C:evil.xml', 'xl\\evil.xml', 'xl//x.xml', 'xl/./x.xml', 'a\u0000b']) {
      await rejects(buildZip(minimalXlsxEntries([{ name: n, data: '1' }])), InvalidArchive, /unsafe|name/);
    }
  });
});
