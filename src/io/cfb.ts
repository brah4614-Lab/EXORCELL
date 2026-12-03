// Minimal, bounds-checked Compound File Binary reader: just enough to confirm that a CFB
// container holds a `Workbook` or `Book` stream starting with a valid BIFF BOF record
// (workbook globals). Generic CFB files (e.g. .doc, .msg) are rejected.
import { InvalidArchive, UnsupportedFile } from './limits.ts';

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const MAX_REG_SECT = 0xfffffffa;

export function isCfb(bytes: Uint8Array): boolean {
  return bytes.length >= 512 && CFB_MAGIC.every((b, i) => bytes[i] === b);
}

export interface XlsInfo { readonly stream: 'Workbook' | 'Book'; readonly biff: 'BIFF8' | 'BIFF5' | 'BIFF2-4' }

export function validateXls(bytes: Uint8Array): XlsInfo {
  if (!isCfb(bytes)) throw new UnsupportedFile('Not a compound file.');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bad = (d: string): never => { throw new InvalidArchive('malformed legacy XLS container', d); };
  if (dv.getUint16(28, true) !== 0xfffe) bad('byte order');
  const shift = dv.getUint16(30, true);
  if (shift !== 9 && shift !== 12) bad('sector size');
  if (dv.getUint16(32, true) !== 6) bad('mini sector size');
  const sectorSize = 1 << shift;
  const numFat = dv.getUint32(44, true);
  const firstDir = dv.getUint32(48, true);
  const cutoff = dv.getUint32(56, true);
  const firstMiniFat = dv.getUint32(60, true);
  const firstDifat = dv.getUint32(68, true);
  const numDifat = dv.getUint32(72, true);
  if (cutoff !== 4096) bad('mini stream cutoff');
  const sectorCount = Math.floor((bytes.length - sectorSize) / sectorSize);
  if (sectorCount <= 0 || numFat > sectorCount) bad('sector counts');
  const off = (s: number) => {
    if (s >= sectorCount) bad(`sector ${s} out of bounds`);
    return (s + 1) * sectorSize;
  };

  // FAT sector list from the header DIFAT plus the DIFAT chain.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109 && fatSectors.length < numFat; i++) fatSectors.push(dv.getUint32(76 + i * 4, true));
  let difat = firstDifat;
  for (let n = 0; n < numDifat && fatSectors.length < numFat; n++) {
    if (difat > MAX_REG_SECT) bad('DIFAT chain');
    const base = off(difat);
    for (let i = 0; i < sectorSize / 4 - 1 && fatSectors.length < numFat; i++) fatSectors.push(dv.getUint32(base + i * 4, true));
    difat = dv.getUint32(base + sectorSize - 4, true);
  }
  if (fatSectors.length !== numFat) bad('FAT sector list');
  const fatEntries = (sectorSize / 4) * numFat;
  const fat = (s: number): number => {
    if (s >= fatEntries) bad('FAT index');
    const fs = fatSectors[Math.floor(s / (sectorSize / 4))];
    return dv.getUint32(off(fs) + (s % (sectorSize / 4)) * 4, true);
  };
  /** Follows a FAT chain (cycle- and bounds-checked); stops early after `stopAfter` sectors. */
  const chain = (start: number, stopAfter = Infinity): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let s = start; s !== ENDOFCHAIN; s = fat(s)) {
      if (s > MAX_REG_SECT || s === FREESECT || seen.has(s) || out.length >= sectorCount) bad('sector chain');
      seen.add(s);
      out.push(s);
      if (out.length >= stopAfter) break;
    }
    return out;
  };

  // Directory entries.
  const dirSectors = chain(firstDir);
  let root: { start: number; size: number } | null = null;
  let book: { name: 'Workbook' | 'Book'; start: number; size: number } | null = null;
  for (const ds of dirSectors) {
    const base = off(ds);
    for (let e = 0; e < sectorSize / 128; e++) {
      const p = base + e * 128;
      const nameLen = dv.getUint16(p + 64, true);
      if (nameLen < 2 || nameLen > 64) continue;
      let name = '';
      for (let i = 0; i < nameLen / 2 - 1; i++) name += String.fromCharCode(dv.getUint16(p + i * 2, true));
      const type = bytes[p + 66];
      const start = dv.getUint32(p + 116, true);
      const size = dv.getUint32(p + 120, true);
      if (type === 5 && !root) root = { start, size };
      if (type === 2 && !book && (name === 'Workbook' || name === 'Book')) book = { name, start, size };
    }
  }
  if (!book) throw new UnsupportedFile('This compound file does not contain an Excel workbook stream.');
  if (book.size < 8) bad('workbook stream too short');

  // First 8 bytes of the workbook stream.
  let head: Uint8Array;
  if (book.size >= cutoff) {
    const first = chain(book.start, 1)[0];
    head = bytes.subarray(off(first), off(first) + 8);
  } else {
    if (!root) bad('missing root entry');
    const miniFatChain = chain(firstMiniFat);
    const miniFat = (m: number): number => {
      const per = sectorSize / 4;
      const sect = miniFatChain[Math.floor(m / per)];
      if (sect === undefined) bad('mini FAT index');
      return dv.getUint32(off(sect) + (m % per) * 4, true);
    };
    if (miniFat(book.start) === FREESECT) bad('unallocated mini sector');
    const container = chain(root!.start);
    const pos = book.start * 64;
    const cs = container[Math.floor(pos / sectorSize)];
    if (cs === undefined) bad('mini stream bounds');
    const p = off(cs) + (pos % sectorSize);
    head = bytes.subarray(p, p + 8);
  }
  const hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const recId = hv.getUint16(0, true);
  if (recId === 0x0809) {
    const version = hv.getUint16(4, true);
    const kind = hv.getUint16(6, true);
    if (kind !== 0x0005) bad('BOF is not a workbook-globals record');
    if (version === 0x0600) return { stream: book.name, biff: 'BIFF8' };
    if (version === 0x0500) return { stream: book.name, biff: 'BIFF5' };
    return bad('unknown BIFF version');
  }
  if (recId === 0x0409 || recId === 0x0209 || recId === 0x0009) return { stream: book.name, biff: 'BIFF2-4' };
  return bad('workbook stream does not start with a BIFF BOF record');
}
