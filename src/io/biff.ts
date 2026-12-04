// BIFF record-level check of the workbook-globals substream inside a CFB stream.
// Verifies the leading BOF (workbook globals, BIFF5 or BIFF8) and that the substream is a
// well-framed record sequence that reaches its EOF record without leaving the stream.
// It does NOT interpret record contents or later (worksheet) substreams: SheetJS does that,
// and Stage B bounds what it produces.
import { InvalidArchive, UnsupportedFile } from './limits.ts';

const REC_BOF = 0x0809;
const REC_EOF = 0x000a;
const MAX_RECORD_DATA = 8224; // BIFF8 maximum record body
const DT_WORKBOOK_GLOBALS = 0x0005;

export type BiffVersion = 'BIFF8' | 'BIFF5';
/** Reads `len` bytes at `off` from the logical stream (caller guarantees off+len <= size). */
export type StreamReader = (off: number, len: number) => Uint8Array;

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

  let pos = 4 + bofLen;
  for (let n = 0; n < size / 4 + 1; n++) {
    if (pos + 4 > size) bad('workbook-globals substream has no EOF record');
    const rid = u16(pos);
    const len = u16(pos + 2);
    if (len > MAX_RECORD_DATA) bad(`record 0x${rid.toString(16)} length ${len} exceeds the BIFF maximum`);
    if (pos + 4 + len > size) bad(`record 0x${rid.toString(16)} overruns the stream`);
    if (rid === REC_BOF) bad('nested BOF before the globals EOF');
    if (rid === REC_EOF) {
      if (len !== 0) bad('EOF record with a body');
      return version === 0x0600 ? 'BIFF8' : 'BIFF5';
    }
    pos += 4 + len;
  }
  return bad('record walk did not terminate');
}
