// Pre-SheetJS validation of the OLE property-set streams in a legacy XLS container (audit
// finding N2). SheetJS 0.20.3 always parses "\u0005SummaryInformation" and
// "\u0005DocumentSummaryInformation" (parse_xls_props) and trusts every count in them: NumProps,
// dictionary entry counts, vector element counts and string lengths drive loops and allocations
// without being compared with the stream length. A 10.7 KB file declaring 30 million properties
// cost ~2.6 GB. This module walks each section exactly the way SheetJS does, bounds every count
// and extent against the section and the stream, and rejects the container before SheetJS runs.
//
// Where SheetJS itself would throw (an unknown property id, or a type tag it does not accept for
// that id), its parse of that property set stops there and nothing after it is read; validation
// stops at the same point instead of rejecting, so ordinary metadata from other writers still
// imports. Every structural fault that SheetJS would read past is rejected.
import { InvalidArchive } from './limits.ts';

export const PROPERTY_SET_LIMITS = Object.freeze({
  /** Larger than any summary stream Excel writes (thumbnails included); bounds every slice SheetJS takes. */
  maxStreamBytes: 4 * 1024 * 1024,
  /** NumProps per section. */
  maxPropertiesPerSection: 1_000,
  /** Entries in a custom-property dictionary. */
  maxDictionaryEntries: 1_000,
  /** Vector elements (heading pairs count as two) summed over the whole stream. */
  maxVectorElements: 10_000,
});

export type PropertySetKind = 'SummaryInformation' | 'DocumentSummaryInformation';

const VT_I2 = 0x02; const VT_I4 = 0x03; const VT_BOOL = 0x0b; const VT_UI4 = 0x13; const VT_LPSTR = 0x1e; const VT_LPWSTR = 0x1f;
const VT_FILETIME = 0x40; const VT_BLOB = 0x41; const VT_STRING = 0x50; const VT_VECTOR_VARIANT = 0x100c; const VT_VECTOR_LPSTR = 0x101e;

// Expected types SheetJS uses for section 0 (PIDSI tables in SheetJS 0.20.3). Ids absent here make SheetJS throw.
const SUMMARY_PIDSI: Readonly<Record<number, number>> = {
  0x01: VT_I2, 0x02: VT_STRING, 0x03: VT_STRING, 0x04: VT_STRING, 0x05: VT_STRING, 0x06: VT_STRING, 0x07: VT_STRING,
  0x08: VT_STRING, 0x09: VT_STRING, 0x0a: VT_FILETIME, 0x0b: VT_FILETIME, 0x0c: VT_FILETIME, 0x0d: VT_FILETIME,
  0x0e: VT_I4, 0x0f: VT_I4, 0x10: VT_I4, 0x11: 0x47 /* VT_CF thumbnail */, 0x12: VT_STRING, 0x13: VT_I4,
  0x80000000: VT_UI4, 0x80000003: VT_UI4,
};
const DOC_SUMMARY_PIDSI: Readonly<Record<number, number>> = {
  0x01: VT_I2, 0x02: VT_STRING, 0x03: VT_STRING, 0x04: VT_I4, 0x05: VT_I4, 0x06: VT_I4, 0x07: VT_I4, 0x08: VT_I4,
  0x09: VT_I4, 0x0a: VT_I4, 0x0b: VT_BOOL, 0x0c: VT_VECTOR_VARIANT, 0x0d: VT_VECTOR_LPSTR, 0x0e: VT_STRING,
  0x0f: VT_STRING, 0x10: VT_BOOL, 0x11: VT_I4, 0x13: VT_BOOL, 0x16: VT_BOOL, 0x17: VT_I4, 0x18: VT_BLOB,
  0x1a: VT_STRING, 0x1b: VT_STRING, 0x1c: VT_STRING, 0x1d: VT_STRING, 0x80000000: VT_UI4, 0x80000003: VT_UI4,
};

/** Signals that SheetJS stops parsing this property set here (it throws and the caller swallows it). */
class SheetJsStops extends Error {}

class Section {
  private readonly d: DataView;
  readonly start: number;
  readonly end: number;
  private readonly where: string;
  private readonly budget: { vectorElements: number };
  constructor(d: DataView, start: number, end: number, where: string, budget: { vectorElements: number }) {
    this.d = d; this.start = start; this.end = end; this.where = where; this.budget = budget;
  }
  bad(detail: string): never { throw new InvalidArchive('unsafe XLS document property set', `${this.where}: ${detail}`); }
  need(pos: number, n: number, what: string): void {
    if (!Number.isSafeInteger(n) || n < 0 || pos < this.start || pos + n > this.end) this.bad(`${what} extends beyond its section`);
  }
  u16(pos: number, what: string): number { this.need(pos, 2, what); return this.d.getUint16(pos, true); }
  u32(pos: number, what: string): number { this.need(pos, 4, what); return this.d.getUint32(pos, true); }
  vector(count: number, what: string): void {
    this.budget.vectorElements += count;
    if (this.budget.vectorElements > PROPERTY_SET_LIMITS.maxVectorElements) this.bad(`${what}: too many vector elements (${count})`);
  }
  /** SheetJS 'lpstr-cp' / 'lpstr-ansi': u32 byte length + bytes. Returns the position after it. */
  lpstr(pos: number, what: string): number { const n = this.u32(pos, what); this.need(pos + 4, n, what); return pos + 4 + n; }
  /** SheetJS 'lpwstr': u32 character count + 2 bytes per character. */
  lpwstr(pos: number, what: string): number { const n = this.u32(pos, what); this.need(pos + 4, n * 2, what); return pos + 4 + n * 2; }
}

/** VtHeadingPair as parse_VtHeadingPair reads it. */
function headingPair(s: Section, pos: number): number {
  const start = pos;
  const t = s.u16(pos, 'heading string type');
  if (t === 0) throw new SheetJsStops();
  pos += 4;
  pos = t === VT_LPWSTR ? s.lpwstr(pos, 'heading string') : s.lpstr(pos, 'heading string');
  if (pos + 2 <= s.end && s.u16(pos, 'heading padding') === 0 && ((pos - start) & 2)) pos += 2;
  if (s.u16(pos, 'heading part count type') !== VT_I4) throw new SheetJsStops();
  s.need(pos + 4, 4, 'heading part count');
  return pos + 8;
}

function vectorLpstr(s: Section, pos: number, wide: boolean, what: string): void {
  const count = s.u32(pos, what);
  s.vector(count, what);
  pos += 4;
  for (let i = 0; i < count; i++) {
    const start = pos;
    pos = wide ? s.lpwstr(pos, what) : s.lpstr(pos, what);
    if (wide && ((pos - start) & 2)) pos += 2;
  }
}

/** A section-0 property, typed by the PIDSI table (parse_TypedPropertyValue with the expected type). */
function pidsiValue(s: Section, pos: number, expected: number, what: string): void {
  const t = s.u16(pos, `${what} type`);
  s.need(pos, 4, `${what} type`);
  const v = pos + 4;
  if (expected === VT_STRING) {
    // Any tag: VT_LPWSTR is read as UTF-16, everything else as a byte string.
    if (t === VT_LPWSTR) s.lpwstr(v, what); else s.lpstr(v, what);
    return;
  }
  if (expected === VT_VECTOR_LPSTR) {
    if ((t & 0xfffe) !== VT_VECTOR_LPSTR) throw new SheetJsStops();
    vectorLpstr(s, v, t === 0x101f, what);
    return;
  }
  if (t !== expected) throw new SheetJsStops();
  switch (expected) {
    case VT_I2: s.need(v, 2, what); return;
    case VT_I4: case VT_BOOL: case VT_UI4: s.need(v, 4, what); return;
    case VT_FILETIME: s.need(v, 8, what); return;
    case VT_BLOB: case 0x47: { const n = s.u32(v, what); s.need(v + 4, n, what); return; }
    case VT_VECTOR_VARIANT: {
      const count = s.u32(v, what);
      s.vector(count, what);
      let p = v + 4;
      for (let i = 0; i < count / 2; i++) p = headingPair(s, p);
      return;
    }
    default: throw new SheetJsStops();
  }
}

/** A custom-section property (PIDSI === null): SheetJS dispatches on the low byte of the tag. */
function customValue(s: Section, pos: number, what: string): void {
  s.need(pos, 4, `${what} type`);
  const t = s.u16(pos, `${what} type`) & 0xff;
  const v = pos + 4;
  switch (t) {
    case VT_BLOB: { const n = s.u32(v, what); s.need(v + 4, n, what); return; }
    case VT_LPSTR: s.lpstr(v, what); return;
    case VT_LPWSTR: s.lpwstr(v, what); return;
    case VT_I4: case VT_UI4: case VT_BOOL: s.need(v, 4, what); return;
    case 0x05: case VT_FILETIME: s.need(v, 8, what); return;
    default: throw new SheetJsStops();
  }
}

function dictionary(s: Section, pos: number, codePage: number): void {
  const count = s.u32(pos, 'dictionary count');
  if (count > PROPERTY_SET_LIMITS.maxDictionaryEntries) s.bad(`dictionary has ${count} entries`);
  pos += 4;
  for (let j = 0; j < count; j++) {
    s.need(pos, 8, 'dictionary entry');
    const len = s.u32(pos + 4, 'dictionary entry length');
    const bytes = codePage === 1200 ? len * 2 : len;
    s.need(pos + 8, bytes, 'dictionary entry name');
    pos += 8 + bytes + (codePage === 1200 && len % 2 ? 2 : 0);
  }
}

/**
 * One property set (section) at `start`; returns its declared size. Throws SheetJsStops where
 * SheetJS would throw, which abandons the rest of this set (and, for set 0, the stream).
 */
function section(d: DataView, streamLen: number, start: number, pidsi: Readonly<Record<number, number>> | null, where: string, budget: { vectorElements: number }): number {
  if (start + 8 > streamLen) throw new InvalidArchive('unsafe XLS document property set', `${where}: section header beyond the stream`);
  const size = d.getUint32(start, true);
  const n = d.getUint32(start + 4, true);
  // Some writers declare a section larger than what they stored. SheetJS reads such a section anyway,
  // so every read is bounded by the bytes actually present: the smaller of the two ends.
  const s = new Section(d, start, Math.min(start + size, streamLen), where, budget);
  if (n > PROPERTY_SET_LIMITS.maxPropertiesPerSection) s.bad(`NumProps ${n} exceeds ${PROPERTY_SET_LIMITS.maxPropertiesPerSection}`);
  if (8 + 8 * n > size) s.bad(`NumProps ${n} does not fit the section size ${size}`);
  if (start + 8 + 8 * n > streamLen) s.bad(`NumProps ${n} does not fit the stream`);
  const props: { id: number; at: number }[] = [];
  for (let i = 0; i < n; i++) {
    const id = d.getUint32(start + 8 + i * 8, true);
    const off = d.getUint32(start + 12 + i * 8, true);
    if (off < 8 + 8 * n || off >= size || start + off >= s.end) s.bad(`property ${id >>> 0} offset ${off} is outside the value area`);
    props.push({ id, at: start + off });
  }
  props.sort((a, b) => a.at - b.at);
  // The custom section's code page (PID 1) decides how SheetJS reads dictionary names.
  let codePage = 0;
  const cp = props.find((p) => p.id === 1);
  if (cp && pidsi === null && s.u16(cp.at, 'code page type') === VT_I2) codePage = s.u16(cp.at + 4, 'code page');
  for (let i = 0; i < props.length; i++) {
    const p = props[i];
    const what = `property ${p.id >>> 0}`;
    if (pidsi) {
      if (p.id === 0 && i + 1 < props.length && props[i + 1].at === p.at) continue;
      const expected = pidsi[p.id];
      if (expected === undefined) throw new SheetJsStops();
      pidsiValue(s, p.at, expected, what);
    } else if (p.id === 1) {
      if (s.u16(p.at, 'code page type') !== VT_I2) throw new SheetJsStops();
      s.need(p.at + 4, 4, 'code page');
    } else if (p.id === 0) {
      dictionary(s, p.at, codePage);
    } else {
      customValue(s, p.at, what);
    }
  }
  return size;
}

/**
 * Validates one property-set stream the way SheetJS 0.20.3 parse_PropertySetStream reads it.
 * Throws InvalidArchive for anything SheetJS would read beyond its bounds or loop over unbounded.
 */
export function validatePropertySetStream(bytes: Uint8Array, kind: PropertySetKind): void {
  const where = `\\u0005${kind}`;
  const bad = (detail: string): never => { throw new InvalidArchive('unsafe XLS document property set', `${where}: ${detail}`); };
  if (bytes.length > PROPERTY_SET_LIMITS.maxStreamBytes) bad(`stream is ${bytes.length} bytes (limit ${PROPERTY_SET_LIMITS.maxStreamBytes})`);
  if (bytes.length < 48) bad('stream is shorter than a property-set header');
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // SheetJS checks the byte order first and throws (reading nothing else) when it is wrong.
  if (bytes[0] !== 0xfe || bytes[1] !== 0xff) return;
  const numSets = d.getUint32(24, true);
  if (numSets !== 1 && numSets !== 2) bad(`NumSets ${numSets} is not 1 or 2`);
  const first = numSets === 1 ? 48 : 68;
  if (bytes.length < first) bad('stream is shorter than its property-set header');
  const offset0 = d.getUint32(44, true);
  // NumSets 1: SheetJS throws "Length mismatch" (reading nothing more) unless Offset0 is 48.
  if (numSets === 1 && offset0 !== first) return;
  // NumSets 2: SheetJS ignores Offset0 and parses set 0 at 68; anything else is inconsistent.
  if (numSets === 2 && offset0 !== first) bad(`Offset0 ${offset0} does not point just after the header (${first})`);
  const budget = { vectorElements: 0 };
  const pidsi = kind === 'SummaryInformation' ? SUMMARY_PIDSI : DOC_SUMMARY_PIDSI;
  let size0: number;
  try {
    size0 = section(d, bytes.length, first, pidsi, `${where} set 0`, budget);
  } catch (e) {
    if (e instanceof SheetJsStops) return; // SheetJS throws inside set 0 and reads nothing more of this stream
    throw e;
  }
  if (numSets === 1) return;
  const offset1 = d.getUint32(64, true);
  const end0 = first + size0;
  if (offset1 !== end0 && offset1 !== end0 + 2) bad(`Offset1 ${offset1} does not follow set 0 (ends at ${end0})`);
  try {
    section(d, bytes.length, offset1, null, `${where} set 1`, budget);
  } catch (e) {
    if (!(e instanceof SheetJsStops)) throw e;
  }
}

/**
 * SheetJS CFB.find() name matching for a root-level stream: upper-cased, U+0001..U+0006 read as "!",
 * U+0000 removed. Returns the property-set kind a stream name selects, or null.
 */
export function propertySetKindOf(name: string): PropertySetKind | null {
  const n = name.toUpperCase().replace(/[\u0001-\u0006]/g, '!').replace(/\u0000/g, '');
  if (n.includes('DOCUMENTSUMMARYINFORMATION')) return 'DocumentSummaryInformation';
  if (n.includes('SUMMARYINFORMATION')) return 'SummaryInformation';
  return null;
}
