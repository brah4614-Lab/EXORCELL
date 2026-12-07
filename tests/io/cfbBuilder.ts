// Test-only CFB writer. Lays out a valid container (v3/512 or v4/4096 sectors, any number of
// root-level streams, regular and mini streams, multi-sector FAT with DIFAT) and returns the
// bytes plus a Layout describing where everything is, so adversarial tests can edit exact fields.
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
const FREESECT = 0xffffffff;

/** BOF (workbook globals, BIFF8, 16-byte body) only. */
export function bofBiff8(): Uint8Array {
  const b = new Uint8Array(20);
  const dv = new DataView(b.buffer);
  dv.setUint16(0, 0x0809, true); dv.setUint16(2, 16, true); dv.setUint16(4, 0x0600, true); dv.setUint16(6, 0x0005, true);
  return b;
}

export interface SheetSpec { name: string; dt?: number; bofDt?: number; records?: number[] }
export interface BiffWorkbook { data: Uint8Array; bound: number[]; subs: number[]; globalsEnd: number }
const rec = (id: number, body: number[]) => [id & 255, id >> 8, body.length & 255, body.length >> 8, ...body];
const bofRec = (version: number, dt: number, bodyLength = version === 0x0600 ? 16 : 8) => {
  const body = version === 0x0600
    ? [version & 255, version >> 8, dt & 255, dt >> 8, 5, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0]
    : [version & 255, version >> 8, dt & 255, dt >> 8, 5, 0, 0, 0];
  if (bodyLength < 0 || bodyLength > body.length) throw new Error('Invalid test BOF length');
  return rec(0x0809, body.slice(0, bodyLength));
};

/** Globals (BOF, BoundSheet per sheet, one filler record, EOF) followed by one BOF..EOF substream per sheet. */
export function biffWorkbook(
  version = 0x0600,
  sheets: SheetSpec[] = [{ name: 'Sheet1' }],
  globalRecords: number[] = [],
  bofBodyLength = version === 0x0600 ? 16 : 8,
): BiffWorkbook {
  const biff8 = version === 0x0600;
  if (biff8 ? (bofBodyLength !== 8 && bofBodyLength !== 16) : bofBodyLength !== 8) {
    throw new Error('Invalid test BOF body length for BIFF version');
  }
  const boundLen = (n: string) => 4 + 4 + (biff8 ? 4 : 3) + n.length;
  const bofRecordLength = 4 + bofBodyLength;
  const subLengths = sheets.map((sh) => bofRecordLength + (sh.records?.length ?? 0) + 4);
  const subStarts: number[] = [];
  let subOffset = 0;
  for (const length of subLengths) { subStarts.push(subOffset); subOffset += length; }
  const globalsLen = bofRecordLength + sheets.reduce((a, sh) => a + boundLen(sh.name), 0) + globalRecords.length + 6 + 4;
  const out: number[] = [...bofRec(version, 5, bofBodyLength)];
  const bound: number[] = []; const subs: number[] = [];
  sheets.forEach((sh, i) => {
    const pos = globalsLen + subStarts[i];
    bound.push(out.length); subs.push(pos);
    const name = [...sh.name].map((c) => c.charCodeAt(0));
    out.push(...rec(0x0085, [pos & 255, (pos >> 8) & 255, (pos >> 16) & 255, pos >>> 24, 0, sh.dt ?? 0, name.length, ...(biff8 ? [0] : []), ...name]));
  });
  for (const byte of globalRecords) out.push(byte);
  out.push(...rec(0x0042, [0xb0, 0x04]), ...rec(0x000a, []));
  sheets.forEach((sh) => {
    out.push(...bofRec(version, sh.bofDt ?? ((sh.dt ?? 0) === 2 ? 0x20 : 0x10), bofBodyLength));
    for (const byte of sh.records ?? []) out.push(byte);
    out.push(...rec(0x000a, []));
  });
  return { data: new Uint8Array(out), bound, subs, globalsEnd: globalsLen };
}

/** The globals substream only (BOF, one BoundSheet, a record, EOF): used by framing tests that corrupt it. */
export function biff8Globals(version = 0x0600): Uint8Array {
  const w = biffWorkbook(version);
  return w.data.subarray(0, w.globalsEnd);
}

export interface StreamSpec { name: string; data: Uint8Array }
export interface CfbOptions { major?: 3 | 4; streams: StreamSpec[]; fatPad?: number }
export interface Layout {
  ss: number;
  header: number;
  sectorOffset(s: number): number;
  fatEntryOffset(s: number): number;
  dirEntryOffset(i: number): number;
  fatSectors: number[];
  difatSectors: number[];
  dirSectors: number[];
  miniFatSectors: number[];
  containerSectors: number[];
  streamSectors: number[][];
  streamStart: number[];
  totalSectors: number;
}

const ceil = (a: number, b: number) => Math.ceil(a / b);

export function buildCfbEx(opts: CfbOptions): { bytes: Uint8Array; layout: Layout } {
  const major = opts.major ?? 3;
  const ss = major === 3 ? 512 : 4096;
  const per = ss / 4;
  const mini = opts.streams.map((s) => s.data.length > 0 && s.data.length < 4096);
  const nMini = opts.streams.reduce((a, s, i) => a + (mini[i] ? ceil(s.data.length, 64) : 0), 0);
  const nMiniFat = ceil(nMini, per);
  const nContainer = ceil(nMini * 64, ss);
  const nDir = ceil(1 + opts.streams.length, ss / 128);
  const dataCounts = opts.streams.map((s, i) => (mini[i] || s.data.length === 0 ? 0 : ceil(s.data.length, ss)));
  const nData = dataCounts.reduce((a, b) => a + b, 0);
  const base = nDir + nMiniFat + nContainer + nData + (opts.fatPad ?? 0);
  let nFat = 1; let nDifat = 0;
  for (;;) {
    const nd = nFat > 109 ? ceil(nFat - 109, per - 1) : 0;
    const need = ceil(base + nFat + nd, per);
    if (need === nFat && nd === nDifat) break;
    nFat = Math.max(need, 1); nDifat = nFat > 109 ? ceil(nFat - 109, per - 1) : 0;
  }
  const total = base + nFat + nDifat;
  const out = new Uint8Array(ss * (total + 1));
  const dv = new DataView(out.buffer);
  const sec = (n: number) => (n + 1) * ss;
  let next = 0;
  const take = (n: number) => Array.from({ length: n }, () => next++);
  const fatSectors = take(nFat); const difatSectors = take(nDifat); const dirSectors = take(nDir);
  const miniFatSectors = take(nMiniFat); const containerSectors = take(nContainer);
  const streamSectors = opts.streams.map((_, i) => take(dataCounts[i]));
  take(opts.fatPad ?? 0);

  // Header
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((v, i) => { out[i] = v; });
  dv.setUint16(24, 0x003e, true); dv.setUint16(26, major, true); dv.setUint16(28, 0xfffe, true);
  dv.setUint16(30, major === 3 ? 9 : 12, true); dv.setUint16(32, 6, true);
  dv.setUint32(40, major === 4 ? nDir : 0, true);
  dv.setUint32(44, nFat, true); dv.setUint32(48, dirSectors[0], true); dv.setUint32(56, 4096, true);
  dv.setUint32(60, nMiniFat ? miniFatSectors[0] : ENDOFCHAIN, true); dv.setUint32(64, nMiniFat, true);
  dv.setUint32(68, nDifat ? difatSectors[0] : ENDOFCHAIN, true); dv.setUint32(72, nDifat, true);
  for (let i = 0; i < 109; i++) dv.setUint32(76 + i * 4, i < nFat ? fatSectors[i] : FREESECT, true);
  // DIFAT sectors
  difatSectors.forEach((s, k) => {
    for (let i = 0; i < per - 1; i++) {
      const idx = 109 + k * (per - 1) + i;
      dv.setUint32(sec(s) + i * 4, idx < nFat ? fatSectors[idx] : FREESECT, true);
    }
    dv.setUint32(sec(s) + ss - 4, k === nDifat - 1 ? ENDOFCHAIN : difatSectors[k + 1], true);
  });
  // FAT
  const fatEntryOffset = (s: number) => sec(fatSectors[Math.floor(s / per)]) + (s % per) * 4;
  for (let s = 0; s < nFat * per; s++) dv.setUint32(fatEntryOffset(s), FREESECT, true);
  const setFat = (s: number, v: number) => dv.setUint32(fatEntryOffset(s), v, true);
  fatSectors.forEach((s) => setFat(s, FATSECT));
  difatSectors.forEach((s) => setFat(s, DIFSECT));
  const link = (list: number[]) => list.forEach((s, i) => setFat(s, i === list.length - 1 ? ENDOFCHAIN : list[i + 1]));
  [dirSectors, miniFatSectors, containerSectors, ...streamSectors].forEach(link);
  // Mini stream + mini FAT
  const miniStart: number[] = []; let m = 0;
  opts.streams.forEach((s, i) => {
    if (!mini[i]) return;
    miniStart[i] = m;
    const n = ceil(s.data.length, 64);
    for (let k = 0; k < n; k++) {
      dv.setUint32(sec(miniFatSectors[Math.floor((m + k) / per)]) + ((m + k) % per) * 4, k === n - 1 ? ENDOFCHAIN : m + k + 1, true);
    }
    out.set(s.data, sec(containerSectors[0]) + m * 64);
    m += n;
  });
  for (let k = m; k < nMiniFat * per; k++) dv.setUint32(sec(miniFatSectors[Math.floor(k / per)]) + (k % per) * 4, FREESECT, true);
  // Regular streams
  opts.streams.forEach((s, i) => {
    streamSectors[i].forEach((sn, k) => out.set(s.data.subarray(k * ss, (k + 1) * ss), sec(sn)));
  });
  // Directory
  const dirEntryOffset = (i: number) => sec(dirSectors[Math.floor((i * 128) / ss)]) + ((i * 128) % ss);
  for (let i = 0; i < nDir * (ss / 128); i++) {
    const p = dirEntryOffset(i);
    dv.setUint32(p + 68, NOSTREAM, true); dv.setUint32(p + 72, NOSTREAM, true); dv.setUint32(p + 76, NOSTREAM, true);
  }
  const entry = (i: number, name: string, type: number, start: number, size: number, left: number, right: number, child: number) => {
    const p = dirEntryOffset(i);
    for (let k = 0; k < name.length; k++) dv.setUint16(p + k * 2, name.charCodeAt(k), true);
    dv.setUint16(p + 64, (name.length + 1) * 2, true);
    out[p + 66] = type; out[p + 67] = 1;
    dv.setUint32(p + 68, left, true); dv.setUint32(p + 72, right, true); dv.setUint32(p + 76, child, true);
    dv.setUint32(p + 116, start, true); dv.setUint32(p + 120, size, true);
  };
  // Sibling tree under the root: plain BST (MS-CFB order: name length first, then uppercase), all black.
  const L = opts.streams.map(() => NOSTREAM); const R = opts.streams.map(() => NOSTREAM);
  const cmp = (a: number, b: number) => {
    const x = opts.streams[a].name; const y = opts.streams[b].name;
    if (x.length !== y.length) return x.length - y.length;
    return x.toUpperCase() < y.toUpperCase() ? -1 : x.toUpperCase() > y.toUpperCase() ? 1 : 0;
  };
  for (let i = 1; i < opts.streams.length; i++) {
    let n = 0;
    for (;;) {
      const side = cmp(i, n) < 0 ? L : R;
      if (side[n] === NOSTREAM) { side[n] = i + 1; break; }
      n = side[n] - 1;
    }
  }
  entry(0, 'Root Entry', 5, nMini ? containerSectors[0] : ENDOFCHAIN, nMini * 64, NOSTREAM, NOSTREAM, opts.streams.length ? 1 : NOSTREAM);
  const streamStart: number[] = [];
  opts.streams.forEach((s, i) => {
    const start = s.data.length === 0 ? ENDOFCHAIN : mini[i] ? miniStart[i] : streamSectors[i][0];
    streamStart.push(start);
    entry(i + 1, s.name, 2, start, s.data.length, L[i], R[i], NOSTREAM);
  });
  return {
    bytes: out,
    layout: { ss, header: ss, sectorOffset: sec, fatEntryOffset, dirEntryOffset, fatSectors, difatSectors, dirSectors, miniFatSectors, containerSectors, streamSectors, streamStart, totalSectors: total },
  };
}
const NOSTREAM = 0xffffffff;

/** Single-stream convenience used by existing tests (v3, 512-byte sectors; regular if >= 4096 bytes). */
export function buildCfb(streamName: string, content: Uint8Array): Uint8Array {
  return buildCfbEx({ streams: [{ name: streamName, data: content }] }).bytes;
}

/** A BIFF8 Workbook stream of `size` bytes: valid globals first, zero padding after. */
export function workbookStream(size: number, version = 0x0600): Uint8Array {
  const g = biffWorkbook(version).data;
  const out = new Uint8Array(Math.max(size, g.length));
  out.set(g);
  return out;
}
