// Independent Stage-A ZIP structure preflight (no inflation). Locates the EOCD, rejects
// ZIP64 and multi-disk archives, walks the bounded central directory, enforces declared
// size/entry/worksheet limits, and validates every local header and data descriptor,
// including directory entries, computing each entry's complete occupied byte range and
// rejecting out-of-bounds or overlapping ranges. Nothing here trusts zip.js.
import { FILE_LIMITS, InvalidArchive, LimitExceeded } from './limits.ts';
import { decodeEntryName, normalizeEntryName, unsafeNameReason } from './zipNames.ts';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_DESCRIPTOR = 0x08074b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const FLAG_STRONG_ENCRYPTION = 0x0040;
const FLAG_MASKED_HEADER = 0x2000;
const ZIP64_EXTRA_ID = 0x0001;

export interface ZipEntryInfo {
  readonly name: string;
  readonly normalizedName: string;
  readonly isDirectory: boolean;
  readonly flags: number;
  readonly method: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
  readonly dataOffset: number;
  /** Complete occupied range [start, end): local header, data and data descriptor. */
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

export interface ZipStructure {
  readonly entries: readonly ZipEntryInfo[];
  readonly centralDirectoryOffset: number;
  readonly centralDirectorySize: number;
  readonly totalDeclaredUncompressed: number;
  readonly worksheetParts: number;
}

const WORKSHEET_PART = /^xl\/worksheets\/[^/]+\.xml$/;

function fail(reason: string, detail?: string): never {
  throw new InvalidArchive(reason, detail);
}

function hasZip64Extra(dv: DataView, start: number, len: number): boolean {
  let p = start;
  const end = start + len;
  while (p + 4 <= end) {
    const id = dv.getUint16(p, true);
    const size = dv.getUint16(p + 2, true);
    if (id === ZIP64_EXTRA_ID) return true;
    p += 4 + size;
  }
  return false;
}

/** Finds the single EOCD whose comment ends exactly at the end of the file. */
function findEocd(dv: DataView, len: number): number {
  if (len < EOCD_MIN) fail('truncated archive', 'no end-of-central-directory record');
  const lowest = Math.max(0, len - EOCD_MIN - MAX_COMMENT);
  for (let p = len - EOCD_MIN; p >= lowest; p--) {
    if (dv.getUint32(p, true) !== SIG_EOCD) continue;
    const commentLen = dv.getUint16(p + 20, true);
    if (p + EOCD_MIN + commentLen === len) return p;
  }
  return fail('malformed archive', 'end-of-central-directory record not found');
}

export function preflightZip(bytes: Uint8Array): ZipStructure {
  const len = bytes.length;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(dv, len);
  if (eocd >= 20 && dv.getUint32(eocd - 20, true) === SIG_ZIP64_LOCATOR) fail('ZIP64 archive', 'ZIP64 locator present');
  const disk = dv.getUint16(eocd + 4, true);
  const cdDisk = dv.getUint16(eocd + 6, true);
  const entriesOnDisk = dv.getUint16(eocd + 8, true);
  const totalEntries = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) fail('ZIP64 archive', 'ZIP64 sentinel in EOCD');
  if (disk !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) fail('multi-disk archive');
  if (totalEntries > FILE_LIMITS.maxEntries) throw new LimitExceeded('A', 'zip-entries', totalEntries, FILE_LIMITS.maxEntries);
  if (cdSize > FILE_LIMITS.maxCentralDirectoryBytes) {
    throw new LimitExceeded('A', 'central-directory-size', cdSize, FILE_LIMITS.maxCentralDirectoryBytes);
  }
  if (totalEntries === 0) fail('empty archive');
  if (cdOffset + cdSize !== eocd) fail('malformed archive', 'central directory does not end at the EOCD record');

  const entries: ZipEntryInfo[] = [];
  const seen = new Set<string>();
  let totalDeclared = 0;
  let worksheetParts = 0;
  let p = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (p + 46 > eocd || dv.getUint32(p, true) !== SIG_CENTRAL) fail('malformed central directory', `entry ${i}`);
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc32 = dv.getUint32(p + 16, true);
    const compressedSize = dv.getUint32(p + 20, true);
    const uncompressedSize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const diskStart = dv.getUint16(p + 34, true);
    const localOffset = dv.getUint32(p + 42, true);
    const recEnd = p + 46 + nameLen + extraLen + commentLen;
    if (recEnd > eocd) fail('malformed central directory', `entry ${i} overruns the directory`);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff
      || hasZip64Extra(dv, p + 46 + nameLen, extraLen)) fail('ZIP64 archive', `entry ${i}`);
    if (diskStart !== 0) fail('multi-disk archive');
    if (flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION | FLAG_MASKED_HEADER)) fail('encrypted entry', `entry ${i}`);
    if (method !== 0 && method !== 8) fail('unsupported compression method', `entry ${i} uses method ${method}`);
    const name = decodeEntryName(bytes.subarray(p + 46, p + 46 + nameLen), (flags & FLAG_UTF8) !== 0);
    if (name === null) fail('invalid entry name encoding', `entry ${i}`);
    const unsafe = unsafeNameReason(name);
    if (unsafe) fail('unsafe entry name', `${unsafe}: ${JSON.stringify(name)}`);
    const normalizedName = normalizeEntryName(name);
    if (seen.has(normalizedName)) fail('duplicate entry name', JSON.stringify(name));
    seen.add(normalizedName);
    const isDirectory = name.endsWith('/');
    if (isDirectory && (compressedSize !== 0 || uncompressedSize !== 0 || (flags & FLAG_DESCRIPTOR))) {
      fail('invalid directory entry', JSON.stringify(name));
    }
    if (method === 0 && compressedSize !== uncompressedSize) fail('stored entry size mismatch', JSON.stringify(name));
    if (uncompressedSize > FILE_LIMITS.maxEntryUncompressedBytes) {
      throw new LimitExceeded('A', 'entry-declared-size', uncompressedSize, FILE_LIMITS.maxEntryUncompressedBytes);
    }
    totalDeclared += uncompressedSize;
    if (totalDeclared > FILE_LIMITS.maxTotalUncompressedBytes) {
      throw new LimitExceeded('A', 'total-declared-size', totalDeclared, FILE_LIMITS.maxTotalUncompressedBytes);
    }
    if (WORKSHEET_PART.test(normalizedName) && ++worksheetParts > FILE_LIMITS.maxWorksheetParts) {
      throw new LimitExceeded('A', 'worksheet-parts', worksheetParts, FILE_LIMITS.maxWorksheetParts);
    }
    const local = checkLocal(dv, bytes, { name, nameBytes: bytes.subarray(p + 46, p + 46 + nameLen), flags, method, crc32, compressedSize, uncompressedSize, localOffset, limit: cdOffset });
    entries.push(Object.freeze({
      name, normalizedName, isDirectory, flags, method, crc32, compressedSize, uncompressedSize,
      localHeaderOffset: localOffset, dataOffset: local.dataOffset, rangeStart: localOffset, rangeEnd: local.rangeEnd,
    }));
    p = recEnd;
  }
  if (p !== eocd) fail('malformed central directory', 'trailing bytes before the EOCD record');

  // Occupied ranges must not overlap and must start at offset 0 (no prepended data).
  const sorted = [...entries].sort((a, b) => a.rangeStart - b.rangeStart);
  if (sorted[0].rangeStart !== 0) fail('malformed archive', 'data before the first local header');
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].rangeStart < sorted[i - 1].rangeEnd) {
      fail('overlapping entries', `${JSON.stringify(sorted[i - 1].name)} and ${JSON.stringify(sorted[i].name)}`);
    }
  }
  return Object.freeze({
    entries: Object.freeze(entries), centralDirectoryOffset: cdOffset, centralDirectorySize: cdSize,
    totalDeclaredUncompressed: totalDeclared, worksheetParts,
  });
}

interface CentralFields {
  name: string; nameBytes: Uint8Array; flags: number; method: number; crc32: number;
  compressedSize: number; uncompressedSize: number; localOffset: number; limit: number;
}

function checkLocal(dv: DataView, bytes: Uint8Array, c: CentralFields): { dataOffset: number; rangeEnd: number } {
  const at = c.localOffset;
  const who = JSON.stringify(c.name);
  if (at + 30 > c.limit || dv.getUint32(at, true) !== SIG_LOCAL) fail('local header missing or out of bounds', who);
  const flags = dv.getUint16(at + 6, true);
  const method = dv.getUint16(at + 8, true);
  const crc = dv.getUint32(at + 14, true);
  const comp = dv.getUint32(at + 18, true);
  const uncomp = dv.getUint32(at + 22, true);
  const nameLen = dv.getUint16(at + 26, true);
  const extraLen = dv.getUint16(at + 28, true);
  if (flags !== c.flags) fail('local header disagrees with central directory', `${who}: flags`);
  if (method !== c.method) fail('local header disagrees with central directory', `${who}: method`);
  if (nameLen !== c.nameBytes.length || at + 30 + nameLen > c.limit) fail('local header disagrees with central directory', `${who}: name`);
  const localName = bytes.subarray(at + 30, at + 30 + nameLen);
  for (let i = 0; i < nameLen; i++) {
    if (localName[i] !== c.nameBytes[i]) fail('local header disagrees with central directory', `${who}: name`);
  }
  if (hasZip64Extra(dv, at + 30 + nameLen, Math.min(extraLen, Math.max(0, c.limit - (at + 30 + nameLen))))) fail('ZIP64 archive', who);
  const dataOffset = at + 30 + nameLen + extraLen;
  const dataEnd = dataOffset + c.compressedSize;
  if (dataEnd > c.limit) fail('entry data out of bounds', who);
  if (!(flags & FLAG_DESCRIPTOR)) {
    if (crc !== c.crc32 || comp !== c.compressedSize || uncomp !== c.uncompressedSize) {
      fail('local header disagrees with central directory', `${who}: CRC or sizes`);
    }
    return { dataOffset, rangeEnd: dataEnd };
  }
  // Data descriptor: local CRC/sizes must be zero or agree; parse both legal forms.
  if ((crc !== 0 && crc !== c.crc32) || (comp !== 0 && comp !== c.compressedSize) || (uncomp !== 0 && uncomp !== c.uncompressedSize)) {
    fail('local header disagrees with central directory', `${who}: CRC or sizes`);
  }
  const matches = (p: number) => p + 12 <= c.limit
    && dv.getUint32(p, true) === c.crc32 && dv.getUint32(p + 4, true) === c.compressedSize && dv.getUint32(p + 8, true) === c.uncompressedSize;
  if (dataEnd + 16 <= c.limit && dv.getUint32(dataEnd, true) === SIG_DESCRIPTOR && matches(dataEnd + 4)) {
    return { dataOffset, rangeEnd: dataEnd + 16 };
  }
  if (matches(dataEnd)) return { dataOffset, rangeEnd: dataEnd + 12 };
  return fail('data descriptor missing or disagrees with central directory', who);
}
