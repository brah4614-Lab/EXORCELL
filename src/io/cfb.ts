// Bounds-checked Compound File Binary validator for legacy XLS. Before SheetJS may see the
// bytes it proves: header fields, FAT/DIFAT structure (header-listed FAT/DIFAT sectors are claimed
// once), a directory tree reachable from the root without cycles or shared nodes, the exact direct-root
// Workbook stream SheetJS selects (Workbook first, then Book), chains for EVERY stream, mini stream,
// mini FAT and directory that are in bounds, acyclic, exactly as long as their declared size, and never
// overlapping each other; sibling trees retain strict name ordering with every unclaimed FAT slot free;
// finally a BIFF BOF + framed globals substream whose BoundSheet references are validated (biff.ts).
// Generic CFB files (.doc, .msg ...) are rejected as UnsupportedFile.
import { checkBiffGlobals, type StreamReader } from './biff.ts';
import { CFB_PREFLIGHT_LIMITS, InvalidArchive, LimitExceeded, UnsupportedFile } from './limits.ts';
import { PROPERTY_SET_LIMITS, propertySetKindOf, validatePropertySetStream, type PropertySetKind } from './propertySets.ts';

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const NOSTREAM = 0xffffffff;
const FREESECT = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
const MAX_REG_SECT = 0xfffffffa;
const MINI_SECTOR = 64;
const MINI_CUTOFF = 4096;
const DIR_ENTRY = 128;

export function isCfb(bytes: Uint8Array): boolean {
  return bytes.length >= 512 && CFB_MAGIC.every((b, i) => bytes[i] === b);
}

export interface XlsInfo { readonly stream: 'Workbook' | 'Book'; readonly biff: 'BIFF8' | 'BIFF5' }

const bad = (d: string): never => { throw new InvalidArchive('malformed legacy XLS container', d); };

interface DirEntry { idx: number; name: string; type: number; color: number; left: number; right: number; child: number; start: number; size: number }

class Container {
  readonly bytes: Uint8Array;
  readonly dv: DataView;
  readonly ss: number;
  readonly count: number;
  readonly owner: Uint8Array;
  fat = new Uint32Array(0);
  constructor(bytes: Uint8Array, shift: number) {
    this.bytes = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.ss = 1 << shift;
    this.count = Math.floor((bytes.length - this.ss) / this.ss);
    if (this.count < 2) bad('file too small for a FAT and a directory');
    this.owner = new Uint8Array(this.count);
  }
  off(s: number): number {
    if (s >= this.count) bad(`sector ${s} out of bounds`);
    return (s + 1) * this.ss;
  }
  claim(s: number, what: string): void {
    this.off(s);
    if (this.owner[s]) bad(`sector ${s} is used twice (${what})`);
    this.owner[s] = 1;
  }
  /** Walks a FAT chain: in bounds, acyclic (sectors are claimed once file-wide), ends at ENDOFCHAIN. */
  chain(start: number, what: string): number[] {
    const out: number[] = [];
    for (let s = start; s !== ENDOFCHAIN; s = this.fat[s]) {
      if (s > MAX_REG_SECT || s >= this.fat.length) bad(`${what}: chain leaves the FAT (sector ${s >>> 0})`);
      this.claim(s, what);
      out.push(s);
    }
    return out;
  }
}

function loadFat(c: Container, numFat: number, firstDifat: number, numDifat: number): void {
  const per = c.ss / 4;
  if (numFat < 1 || numFat > c.count) bad('FAT sector count');
  const list: number[] = [];
  for (let i = 0; i < Math.min(numFat, 109); i++) list.push(c.dv.getUint32(76 + i * 4, true));
  const expectDifat = numFat > 109 ? Math.ceil((numFat - 109) / (per - 1)) : 0;
  if (numDifat !== expectDifat) bad('DIFAT sector count does not match the FAT sector count');
  if (expectDifat === 0 && firstDifat !== ENDOFCHAIN && firstDifat !== FREESECT) bad('DIFAT start without DIFAT sectors');
  const difat: number[] = [];
  let next = firstDifat;
  for (let n = 0; n < expectDifat; n++) {
    if (next > MAX_REG_SECT) bad('DIFAT chain ends early');
    c.claim(next, 'DIFAT');
    difat.push(next);
    const base = c.off(next);
    const take = Math.min(per - 1, numFat - list.length);
    for (let i = 0; i < take; i++) list.push(c.dv.getUint32(base + i * 4, true));
    next = c.dv.getUint32(base + c.ss - 4, true);
  }
  if (expectDifat > 0 && next !== ENDOFCHAIN) bad('DIFAT chain does not end');
  const fat = new Uint32Array(numFat * per);
  list.forEach((s, k) => {
    if (s > MAX_REG_SECT) bad('FAT sector list entry');
    c.claim(s, 'FAT');
    const base = c.off(s);
    for (let i = 0; i < per; i++) fat[k * per + i] = c.dv.getUint32(base + i * 4, true);
  });
  // Some widely-used legacy CFB writers (including Apache POI's date-windowing fixtures) list a
  // FAT sector in the header DIFAT but leave its own FAT entry as ENDOFCHAIN instead of FATSECT.
  // The header list is authoritative for locating FAT sectors; we still claim every such sector
  // before any chain walk, so no stream/directory/miniFAT chain can overlap it. FREESECT or an
  // ordinary sector link remains invalid here.
  for (const s of list) if (fat[s] !== FATSECT && fat[s] !== ENDOFCHAIN) bad(`FAT sector ${s} is neither marked FAT nor ENDOFCHAIN`);
  for (const s of difat) if (fat[s] !== DIFSECT) bad(`DIFAT sector ${s} is not marked as a DIFAT sector`);
  c.fat = fat;
}

function readDirectory(c: Container, sectors: number[], major: number): DirEntry[] {
  const out: DirEntry[] = [];
  for (const s of sectors) {
    for (let e = 0; e < c.ss / DIR_ENTRY; e++) {
      const p = c.off(s) + e * DIR_ENTRY;
      const nameLen = c.dv.getUint16(p + 64, true);
      const type = c.bytes[p + 66];
      if ((type !== 0 || nameLen !== 0) && (nameLen < 2 || nameLen > 64 || nameLen % 2 !== 0)) {
        bad(`directory entry ${out.length}: name length ${nameLen}`);
      }
      let name = '';
      if (nameLen >= 2 && nameLen <= 64 && nameLen % 2 === 0) {
        // Match SheetJS's UTF-16 decoder: it excludes the final two bytes even when a
        // legacy writer did not store a NUL terminator in an otherwise bounded name field.
        for (let i = 0; i < nameLen / 2 - 1; i++) name += String.fromCharCode(c.dv.getUint16(p + i * 2, true));
      }
      out.push({
        idx: out.length, name, type, color: c.bytes[p + 67], left: c.dv.getUint32(p + 68, true), right: c.dv.getUint32(p + 72, true),
        child: c.dv.getUint32(p + 76, true), start: c.dv.getUint32(p + 116, true),
        // MS-CFB 2.6.3: old 512-byte-sector writers may leave the high DWORD
        // uninitialized; for v3, readers MUST ignore it and use the low DWORD.
        size: c.dv.getUint32(p + 120, true) + (major === 3 ? 0 : c.dv.getUint32(p + 124, true) * 0x100000000),
      });
      const d = out[out.length - 1];
      if (d.type !== 0) checkEntryName(c, p, d, nameLen, !(d.idx === 0 && d.type === 5));
    }
  }
  return out;
}

function checkEntryName(c: Container, p: number, d: DirEntry, nameLen: number, requireTerminator = true): void {
  if (d.type !== 1 && d.type !== 2 && d.type !== 5) bad(`directory entry ${d.idx}: unknown object type ${d.type}`);
  if (nameLen < 2 || nameLen > 64 || nameLen % 2 !== 0) bad(`directory entry ${d.idx}: name length ${nameLen}`);
  if (requireTerminator && c.dv.getUint16(p + nameLen - 2, true) !== 0) bad(`directory entry ${d.idx}: name is not NUL-terminated`);
  if (d.size > 0xffffffff) bad(`directory entry ${d.idx}: stream size above 4 GB`);
  if (d.color !== 0 && d.color !== 1) bad(`directory entry ${d.idx}: color flag ${d.color} is neither red nor black`);
}

/** Every allocated entry must be reachable from the root exactly once; returns the root's own level. */
function checkTree(entries: DirEntry[]): Set<number> {
  const n = entries.length;
  if (entries[0].type !== 5) bad('first directory entry is not the root storage');
  if (entries[0].left !== NOSTREAM || entries[0].right !== NOSTREAM) bad('root entry has siblings');
  const seen = new Uint8Array(n);
  seen[0] = 1;
  const stack = [0];
  while (stack.length) {
    const e = entries[stack.pop() as number];
    const refs = [e.left, e.right, ...(e.type === 2 ? [] : [e.child])];
    if (e.type === 2 && e.child !== NOSTREAM) bad(`stream entry ${e.idx} has a child`);
    for (const r of refs) {
      if (r === NOSTREAM) continue;
      if (r >= n) bad(`directory entry ${e.idx}: reference ${r} out of bounds`);
      const t = entries[r];
      if (t.type === 0) bad(`directory entry ${e.idx} references the unallocated entry ${r}`);
      if (t.type === 5) bad('second root storage');
      if (seen[r]) bad(`directory entry ${r} is referenced twice (cycle or shared node)`);
      seen[r] = 1;
      stack.push(r);
    }
  }
  for (const e of entries) if (e.type !== 0 && !seen[e.idx]) bad(`directory entry ${e.idx} is unreachable from the root`);
  const level = new Set<number>();
  const q = entries[0].child === NOSTREAM ? [] : [entries[0].child];
  while (q.length) {
    const i = q.pop() as number;
    level.add(i);
    for (const r of [entries[i].left, entries[i].right]) if (r !== NOSTREAM) q.push(r);
  }
  return level;
}

/** Simple (single code unit) uppercase mapping; characters whose full mapping expands are left unchanged. */
const upper = (ch: string): string => { const u = ch.toUpperCase(); return u.length === 1 ? u : ch; };
/** MS-CFB 2.6.4 name order: shorter stored name length first, then uppercased UTF-16 code units. */
function compareNames(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) {
    const x = upper(a[i]).charCodeAt(0);
    const y = upper(b[i]).charCodeAt(0);
    if (x !== y) return x - y;
  }
  return 0;
}

/** MS-CFB sibling-tree topology and strict name order. Colour balance is advisory for this reader:
 * SheetJS traverses the validated links without using the red/black colours, and real POI/Excel
 * compatibility fixtures contain red roots/red parent-child pairs. Keep colour-byte range validation,
 * cycle/shared-node checks and strict ordering; those are the safety-relevant invariants here. */
function checkSiblingTrees(entries: DirEntry[]): void {
  for (const owner of entries) {
    if ((owner.type !== 1 && owner.type !== 5) || owner.child === NOSTREAM) continue;
    const stack = [{ i: owner.child, lo: -1, hi: -1 }];
    while (stack.length) {
      const { i, lo, hi } = stack.pop() as { i: number; lo: number; hi: number };
      const e = entries[i];
      if (lo >= 0 && compareNames(e.name, entries[lo].name) <= 0) bad(`directory entry ${i}: sibling name is not greater than entry ${lo} (order or duplicate)`);
      if (hi >= 0 && compareNames(e.name, entries[hi].name) >= 0) bad(`directory entry ${i}: sibling name is not less than entry ${hi} (order or duplicate)`);
      if (e.left !== NOSTREAM) stack.push({ i: e.left, lo, hi: i });
      if (e.right !== NOSTREAM) stack.push({ i: e.right, lo: i, hi });
    }
  }
}

function selectWorkbook(entries: DirEntry[], rootLevel: Set<number>): DirEntry {
  // SheetJS 0.20.3 calls CFB.find('/Workbook') first and only falls back to CFB.find('/Book').
  // Some legitimate legacy files contain both streams. Match that deterministic parser behavior
  // instead of rejecting a file that SheetJS itself will parse unambiguously.
  const isWorkbookName = (e: DirEntry): boolean => e.idx > 0 && e.name !== '' && ['WORKBOOK', 'BOOK'].includes(e.name.toUpperCase());
  // SheetJS keeps type-0 directory slots in FileIndex and its fallback filename lookup can
  // still match their retained names. Reject only a stale slot that could impersonate Workbook/Book;
  // other stale names are common in old Excel files and do not affect file selection.
  if (entries.some((e) => e.type === 0 && isWorkbookName(e))) {
    bad('unallocated Workbook/Book directory entry could shadow SheetJS stream selection');
  }
  const hits = entries.filter((e) => e.type !== 0 && isWorkbookName(e));
  const direct = hits.filter((e) => rootLevel.has(e.idx));
  const workbooks = direct.filter((e) => e.name.toUpperCase() === 'WORKBOOK');
  const books = direct.filter((e) => e.name.toUpperCase() === 'BOOK');
  if (workbooks.length > 1 || books.length > 1) bad('duplicate direct-root Workbook/Book stream');
  const selected = workbooks[0] ?? books[0];
  if (!selected) {
    if (hits.length > 0) bad('Workbook/Book stream is not a direct child of the root');
    throw new UnsupportedFile('This compound file does not contain an Excel workbook stream.');
  }
  if (selected.type !== 2) bad('Workbook/Book entry is not a stream');
  return selected;
}

export function validateXls(bytes: Uint8Array): XlsInfo {
  if (!isCfb(bytes)) throw new UnsupportedFile('Not a compound file.');
  const hdr = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const major = hdr.getUint16(26, true);
  const shift = hdr.getUint16(30, true);
  if (hdr.getUint16(28, true) !== 0xfffe) bad('byte order');
  if (!((major === 3 && shift === 9) || (major === 4 && shift === 12))) bad('version and sector size disagree');
  if (hdr.getUint16(32, true) !== 6) bad('mini sector size');
  if (hdr.getUint32(56, true) !== MINI_CUTOFF) bad('mini stream cutoff');
  if (major === 3 && hdr.getUint32(40, true) !== 0) bad('directory sector count must be zero for version 3');
  if (bytes.length < 1 << shift) bad('header sector truncated');
  const c = new Container(bytes, shift);
  loadFat(c, hdr.getUint32(44, true), hdr.getUint32(68, true), hdr.getUint32(72, true));

  const dirChain = c.chain(hdr.getUint32(48, true), 'directory');
  if (dirChain.length === 0) bad('no directory');
  if (major === 4 && hdr.getUint32(40, true) !== dirChain.length) bad('directory sector count mismatch');
  const entries = readDirectory(c, dirChain, major);
  const root = entries[0];
  const rootLevel = checkTree(entries);
  // Legacy XLS VBA projects are stored under the reserved _VBA_PROJECT_CUR storage.
  // SheetJS only reads the project when bookVBA is requested, but workbook macros are
  // outside EXORCELL's supported subset: reject the project before any parser sees it.
  if (entries.some((e) => e.type === 1 && e.name.toUpperCase() === '_VBA_PROJECT_CUR')) {
    throw new UnsupportedFile('VBA macro projects are not supported.');
  }
  const selected = selectWorkbook(entries, rootLevel);
  checkSiblingTrees(entries);

  const sectorsOf = (e: DirEntry): number[] => {
    const ch = c.chain(e.start, `stream ${e.idx}`);
    if (ch.length !== Math.ceil(e.size / c.ss)) bad(`stream ${e.idx}: chain length does not match its size`);
    return ch;
  };
  const container = root.size > 0 ? sectorsOf(root) : [];
  const miniFat = loadMiniFat(c, hdr.getUint32(60, true), hdr.getUint32(64, true));
  const miniCount = Math.ceil(root.size / MINI_SECTOR);
  if (miniCount > miniFat.length) bad('mini stream is larger than the mini FAT can address');
  const miniOwner = new Uint8Array(miniCount);
  const miniChainOf = (e: DirEntry): number[] => {
    const out: number[] = [];
    for (let m = e.start; m !== ENDOFCHAIN; m = miniFat[m]) {
      if (m > MAX_REG_SECT || m >= miniCount) bad(`mini stream ${e.idx}: chain leaves the mini stream`);
      if (miniOwner[m]) bad(`mini sector ${m} is used twice`);
      miniOwner[m] = 1;
      out.push(m);
    }
    if (out.length !== Math.ceil(e.size / MINI_SECTOR)) bad(`mini stream ${e.idx}: chain length does not match its size`);
    return out;
  };

  let reader: StreamReader | null = null;
  // SheetJS parses the summary property sets of every XLS (parse_xls_props) with CFB.find('/!...'),
  // which only matches direct children of the root. Keep a reader for each such stream whose name
  // that lookup could select, and validate them before SheetJS (N2). Nested copies (for example in
  // an embedded OLE object's storage) are never read by SheetJS.
  const propertySets: { kind: PropertySetKind; e: DirEntry; read: StreamReader }[] = [];
  for (const e of entries) {
    if (e.type !== 2) continue;
    // SheetJS calls CFB.find(cfb, '!CompObj') and parses this direct-root stream as
    // length-prefixed ANSI/Unicode strings. Bound it before the second parser reads it.
    if (rootLevel.has(e.idx) && e.name.toUpperCase() === 'COMPOBJ' && e.size > CFB_PREFLIGHT_LIMITS.maxCompObjStreamBytes) {
      throw new LimitExceeded('A', 'cfb-compobj-stream', e.size, CFB_PREFLIGHT_LIMITS.maxCompObjStreamBytes);
    }
    if (e.size === 0) continue;
    const kind = rootLevel.has(e.idx) ? propertySetKindOf(e.name) : null;
    if (kind && e.size > PROPERTY_SET_LIMITS.maxStreamBytes) {
      throw new InvalidArchive('unsafe XLS document property set', `\\u0005${kind}: stream is ${e.size} bytes (limit ${PROPERTY_SET_LIMITS.maxStreamBytes})`);
    }
    let r: StreamReader;
    if (e.size < MINI_CUTOFF) {
      const mc = miniChainOf(e);
      r = makeReader(c, mc, MINI_SECTOR, (m) => c.off(container[Math.floor((m * MINI_SECTOR) / c.ss)]) + ((m * MINI_SECTOR) % c.ss));
    } else {
      const ch = sectorsOf(e);
      r = makeReader(c, ch, c.ss, (s) => c.off(s));
    }
    if (e === selected) reader = r;
    if (kind) propertySets.push({ kind, e, read: r });
  }
  checkFreeSectors(c);
  for (const kind of ['SummaryInformation', 'DocumentSummaryInformation'] as const) {
    if (propertySets.filter((p) => p.kind === kind).length > 1) {
      bad(`more than one ${kind} stream (ambiguous property-set selection)`);
    }
  }
  for (const p of propertySets) validatePropertySetStream(p.read(0, p.e.size), p.kind);
  if (!reader || selected.size < 12) bad('workbook stream too short');
  const biff = checkBiffGlobals(reader as StreamReader, selected.size);
  return { stream: selected.name.toUpperCase() === 'WORKBOOK' ? 'Workbook' : 'Book', biff };
}

/**
 * MS-CFB 2.3/4.1: a sector no chain claimed, and a FAT slot past the last physical sector, must be FREESECT.
 * Documented deviation: ENDOFCHAIN is tolerated there. SheetJS's own XLS writer (which produces our PHE
 * replica) fills unused FAT slots with ENDOFCHAIN; a slot nothing points at cannot start or join a chain
 * the validator follows. Every other value (a sector number, FATSECT, DIFSECT) is rejected.
 */
function checkFreeSectors(c: Container): void {
  const ok = (v: number): boolean => v === FREESECT || v === ENDOFCHAIN;
  for (let s = 0; s < c.count; s++) {
    if (!c.owner[s] && !ok(c.fat[s])) bad(`sector ${s} is not part of any chain but is not marked free`);
  }
  for (let s = c.count; s < c.fat.length; s++) {
    if (!ok(c.fat[s])) bad(`FAT entry ${s} lies beyond the last sector but is not marked free`);
  }
}

function loadMiniFat(c: Container, first: number, num: number): Uint32Array {
  if (num === 0) {
    if (first !== ENDOFCHAIN && first !== FREESECT) bad('mini FAT start without mini FAT sectors');
    return new Uint32Array(0);
  }
  const ch = c.chain(first, 'mini FAT');
  if (ch.length !== num) bad('mini FAT sector count mismatch');
  const per = c.ss / 4;
  const out = new Uint32Array(ch.length * per);
  ch.forEach((s, k) => { for (let i = 0; i < per; i++) out[k * per + i] = c.dv.getUint32(c.off(s) + i * 4, true); });
  return out;
}

/** Random-access reader over a validated chain of fixed-size units. */
function makeReader(c: Container, units: number[], unitSize: number, locate: (unit: number) => number): StreamReader {
  return (off, len) => {
    const out = new Uint8Array(len);
    for (let done = 0; done < len;) {
      const u = Math.floor((off + done) / unitSize);
      const within = (off + done) % unitSize;
      const n = Math.min(len - done, unitSize - within);
      if (u >= units.length) bad('stream read beyond its chain');
      const base = locate(units[u]) + within;
      out.set(c.bytes.subarray(base, base + n), done);
      done += n;
    }
    return out;
  };
}
