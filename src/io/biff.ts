// BIFF record-level check of the workbook-globals substream inside a CFB stream.
// Verifies the leading BOF (workbook globals, BIFF5 or BIFF8), that the substream is a
// well-framed record sequence that reaches its EOF record without leaving the stream, and
// the sheet references: every BoundSheet record (MS-XLS 2.4.28) is well framed, has a legal
// unique name and a distinct lbPlyPos that points at a BOF of the matching sheet type whose
// own record framing reaches a matching EOF inside the stream, without overlapping any other
// substream. It does NOT interpret worksheet cell records: SheetJS does that, and Stage B
// bounds what it produces.
import { InvalidArchive, UnsupportedFile } from './limits.ts';

const REC_BOF = 0x0809;
const REC_EOF = 0x000a;
const MAX_RECORD_DATA = 8224; // BIFF8 maximum record body
const REC_BOUNDSHEET = 0x0085;
const DT_WORKBOOK_GLOBALS = 0x0005;
// BoundSheet type -> BOF substream type (MS-XLS 2.4.28, 2.4.21). Macro (1) and VBA (6) sheets are unsupported.
const SHEET_BOF: Readonly<Record<number, number>> = { 0: 0x0010, 2: 0x0020 };
const NAME_FORBIDDEN = /[\u0000\u0003:\\*?/[\]]/;

interface Sheet { pos: number; dt: number }

export type BiffVersion = 'BIFF8' | 'BIFF5';
/** Reads `len` bytes at `off` from the logical stream (caller guarantees off+len <= size). */
export type StreamReader = (off: number, len: number) => Uint8Array;

const fail = (d: string): never => { throw new InvalidArchive('malformed legacy XLS container', d); };

function readBoundSheet(read: StreamReader, at: number, len: number, biff8: boolean, names: Set<string>): Sheet {
  if (len < 8) fail(`BoundSheet record length ${len}`);
  const b = read(at, len);
  const pos = (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
  if ((b[4] & 3) > 2) fail('BoundSheet hidden state');
  const dt = b[5];
  if (dt === 1 || dt === 6) throw new UnsupportedFile('Macro and VBA sheets are not supported.');
  if (!(dt in SHEET_BOF)) fail(`BoundSheet sheet type ${dt}`);
  const cch = b[6];
  if (cch < 1 || cch > 31) fail(`BoundSheet name length ${cch}`);
  const wide = biff8 && b.length > 7 && (b[7] & 1) === 1;
  if (biff8 && (b[7] & 0xfe) !== 0) fail('BoundSheet name flags');
  if (len !== (biff8 ? 8 : 7) + cch * (wide ? 2 : 1)) fail('BoundSheet name does not fill its record');
  let name = '';
  for (let i = 0; i < cch; i++) {
    const o = (biff8 ? 8 : 7) + i * (wide ? 2 : 1);
    name += String.fromCharCode(wide ? b[o] | (b[o + 1] << 8) : b[o]);
  }
  if (NAME_FORBIDDEN.test(name) || name.startsWith("'") || name.endsWith("'")) fail('BoundSheet name has a forbidden character');
  const key = name.toUpperCase();
  if (names.has(key)) fail('duplicate sheet name');
  names.add(key);
  return { pos, dt };
}

/** Walks one sheet substream (nested BOF/EOF pairs allowed) and returns the offset just past its closing EOF. */
function walkSubstream(read: StreamReader, size: number, start: number, wantDt: number, version: number, bofLen: number): number {
  const u16 = (o: number): number => { const b = read(o, 2); return b[0] | (b[1] << 8); };
  if (start + 4 > size || u16(start) !== REC_BOF) fail(`sheet offset ${start} does not point at a BOF record`);
  let depth = 0;
  let pos = start;
  for (let n = 0; n < size / 4 + 1; n++) {
    if (pos + 4 > size) fail(`sheet substream at ${start} has no EOF record`);
    const rid = u16(pos);
    const len = u16(pos + 2);
    if (len > MAX_RECORD_DATA || pos + 4 + len > size) fail(`sheet substream at ${start}: record 0x${rid.toString(16)} overruns the stream`);
    if (rid === REC_BOF) {
      if (len !== bofLen || pos + 12 > size) fail(`sheet substream at ${start}: BOF record length ${len}`);
      if (u16(pos + 4) !== version) fail(`sheet substream at ${start}: BOF version differs from the workbook`);
      if (depth === 0 && u16(pos + 6) !== wantDt) fail(`sheet at ${start}: BOF type 0x${u16(pos + 6).toString(16)} does not match its BoundSheet type`);
      depth++;
    } else if (rid === REC_EOF) {
      if (len !== 0) fail('EOF record with a body');
      if (--depth === 0) return pos + 4;
    }
    pos += 4 + len;
  }
  return fail('sheet record walk did not terminate');
}

function checkSheets(read: StreamReader, size: number, sheets: Sheet[], globalsEnd: number, version: number, bofLen: number): void {
  if (sheets.length === 0) fail('workbook has no BoundSheet record');
  const seen = new Set<number>();
  const ranges: Array<[number, number]> = [];
  for (const sh of sheets) {
    if (seen.has(sh.pos)) fail(`two sheets share the offset ${sh.pos}`);
    seen.add(sh.pos);
    if (sh.pos < globalsEnd || sh.pos >= size) fail(`sheet offset ${sh.pos} is outside the sheet area of the stream`);
    ranges.push([sh.pos, walkSubstream(read, size, sh.pos, SHEET_BOF[sh.dt], version, bofLen)]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) fail('sheet substreams overlap');
}

export function checkBiffGlobals(read: StreamReader, size: number): BiffVersion {
  const bad = (d: string): never => { throw new InvalidArchive('malformed legacy XLS container', d); };
  const u16 = (off: number): number => {
    const b = read(off, 2);
    return b[0] | (b[1] << 8);
  };
  if (size < 12) bad('workbook stream too short for a BOF record');
  const id = u16(0);
  if (id === 0x0009 || id === 0x0209 || id === 0x0409) {
    throw new UnsupportedFile('BIFF2-BIFF4 streams inside a compound file are not supported.');
  }
  if (id !== REC_BOF) bad('workbook stream does not start with a BIFF BOF record');
  const bofLen = u16(2);
  if (bofLen !== 8 && bofLen !== 16) bad(`BOF record length ${bofLen}`);
  if (4 + bofLen > size) bad('BOF record overruns the stream');
  const version = u16(4);
  if (u16(6) !== DT_WORKBOOK_GLOBALS) bad('BOF is not a workbook-globals record');
  if (version !== 0x0600 && version !== 0x0500) bad(`unknown BIFF version 0x${version.toString(16)}`);

  const sheets: Sheet[] = [];
  const names = new Set<string>();
  let pos = 4 + bofLen;
  for (let n = 0; n < size / 4 + 1; n++) {
    if (pos + 4 > size) bad('workbook-globals substream has no EOF record');
    const rid = u16(pos);
    const len = u16(pos + 2);
    if (len > MAX_RECORD_DATA) bad(`record 0x${rid.toString(16)} length ${len} exceeds the BIFF maximum`);
    if (pos + 4 + len > size) bad(`record 0x${rid.toString(16)} overruns the stream`);
    if (rid === REC_BOF) bad('nested BOF before the globals EOF');
    if (rid === REC_BOUNDSHEET) sheets.push(readBoundSheet(read, pos + 4, len, version === 0x0600, names));
    if (rid === REC_EOF) {
      if (len !== 0) bad('EOF record with a body');
      checkSheets(read, size, sheets, pos + 4, version, bofLen);
      return version === 0x0600 ? 'BIFF8' : 'BIFF5';
    }
    pos += 4 + len;
  }
  return bad('record walk did not terminate');
}
