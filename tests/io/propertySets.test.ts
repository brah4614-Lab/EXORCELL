// N2 regression: SheetJS 0.20.3 parses the XLS summary property sets and trusts NumProps, dictionary
// and vector counts and string lengths. Unsafe streams must be rejected before SheetJS (zero calls);
// ordinary metadata must still import.
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { InvalidArchive } from '../../src/io/limits.ts';
import { PROPERTY_SET_LIMITS, propertySetKindOf, validatePropertySetStream } from '../../src/io/propertySets.ts';
import { buildCfbEx, workbookStream } from './cfbBuilder.ts';

const SI = '\u0005SummaryInformation';
const DSI = '\u0005DocumentSummaryInformation';
const FMTID_SI = 'e0859ff2f94f6810ab9108002b27b3d9';
const FMTID_DSI = '02d5cdd59c2e1b10939708002b2cf9ae';
const FMTID_UD = '05d5cdd59c2e1b10939708002b2cf9ae';

class W {
  private b: number[] = [];
  get length(): number { return this.b.length; }
  u8(...v: number[]): this { this.b.push(...v.map((x) => x & 0xff)); return this; }
  u16(v: number): this { return this.u8(v, v >>> 8); }
  u32(v: number): this { return this.u8(v, v >>> 8, v >>> 16, v >>> 24); }
  bytes(v: Uint8Array | number[]): this { this.b.push(...v); return this; }
  hex(h: string): this { return this.bytes(h.match(/../g)!.map((x) => parseInt(x, 16))); }
  pad4(): this { while (this.b.length % 4) this.b.push(0); return this; }
  out(): Uint8Array { return Uint8Array.from(this.b); }
}
const lpstr = (s: string) => { const w = new W().u16(0x1e).u16(0).u32(s.length + 1).bytes([...new TextEncoder().encode(s), 0]); return w.pad4().out(); };
const i4 = (v: number) => new W().u16(0x03).u16(0).u32(v).out();
const i2 = (v: number) => new W().u16(0x02).u16(0).u16(v).u16(0).out();
const filetime = () => new W().u16(0x40).u16(0).u32(0xd53e8000).u32(0x019db1de).out();

interface Prop { id: number; value: Uint8Array; offset?: number }
/** One section: size, NumProps, (id, offset) table, then the 4-aligned values. */
function section(props: Prop[], o: { numProps?: number; size?: number } = {}): Uint8Array {
  const table = 8 + 8 * props.length;
  let at = table;
  const offs = props.map((p) => { const off = p.offset ?? at; at += p.value.length; return off; });
  const w = new W().u32(o.size ?? at).u32(o.numProps ?? props.length);
  props.forEach((p, i) => w.u32(p.id).u32(offs[i]));
  props.forEach((p) => w.bytes(p.value));
  return w.out();
}
/** A property-set stream: header (+ second FMTID/offset when two sets) followed by the sections. */
function stream(sets: Uint8Array[], o: { numSets?: number; fmtids?: string[]; offset0?: number; byteOrder?: number } = {}): Uint8Array {
  const n = o.numSets ?? sets.length;
  const header = n === 2 ? 68 : 48;
  const w = new W().u16(o.byteOrder ?? 0xfffe).u16(0).u32(0x00020006).bytes(new Array(16).fill(0)).u32(n);
  const fmt = o.fmtids ?? [FMTID_SI, FMTID_UD];
  w.hex(fmt[0]).u32(o.offset0 ?? header);
  if (n === 2) w.hex(fmt[1]).u32(header + sets[0].length);
  sets.forEach((s) => w.bytes(s));
  return w.out();
}
const xls = (streams: { name: string; data: Uint8Array }[]) => buildCfbEx({ streams: [{ name: 'Workbook', data: workbookStream(8192) }, ...streams] }).bytes;

function spy(): SheetJsLike & { calls: number } {
  const s = { calls: 0, read: (): SheetJsWorkbook => { s.calls++; return { SheetNames: ['S'], Sheets: { S: { '!data': [[{ t: 'n', v: 1 }]] } } }; } };
  return s;
}
async function run(bytes: Uint8Array): Promise<{ err: unknown; calls: number }> {
  const xl = spy();
  const err = await importWorkbook('t.xls', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}
async function rejected(bytes: Uint8Array, re: RegExp): Promise<void> {
  const { err, calls } = await run(bytes);
  expect(err).toBeInstanceOf(InvalidArchive);
  expect((err as Error).message).toMatch(re);
  expect(calls).toBe(0);
}

/** The audit reproduction: a 64-byte SummaryInformation stream whose single section declares N properties. */
function auditStream(numProps: number): Uint8Array {
  const s = new Uint8Array(64); const d = new DataView(s.buffer);
  s.set([0xfe, 0xff]); d.setUint32(4, 0x00020005, true); d.setUint32(24, 1, true);
  s.set(FMTID_SI.match(/../g)!.map((x) => parseInt(x, 16)), 28); d.setUint32(44, 48, true);
  d.setUint32(48, 16, true); d.setUint32(52, numProps, true);
  return s;
}

describe('N2: unsafe XLS property sets are rejected before SheetJS', () => {
  it('rejects the reproduced 5,000,000 and 30,000,000 NumProps streams with zero SheetJS calls', async () => {
    for (const n of [5_000_000, 30_000_000]) await rejected(xls([{ name: SI, data: auditStream(n) }]), new RegExp(`NumProps ${n} exceeds 1000`));
  });

  it('rejects NumProps that does not fit the section or the stream, and the ceiling is 1,000', async () => {
    await rejected(xls([{ name: SI, data: auditStream(10) }]), /does not fit the section size/);
    const many = Array.from({ length: 1001 }, (_, i) => ({ id: 0x80000000 + i, value: i4(0) }));
    await rejected(xls([{ name: SI, data: stream([section(many)]) }]), /NumProps 1001 exceeds 1000/);
    expect(PROPERTY_SET_LIMITS.maxPropertiesPerSection).toBe(1000);
  });

  it('rejects NumSets other than 1 or 2', async () => {
    for (const n of [0, 3, 0xffffffff]) await rejected(xls([{ name: SI, data: stream([section([{ id: 2, value: lpstr('t') }])], { numSets: n }) }]), /NumSets/);
  });

  it('rejects property offsets outside the section value area', async () => {
    await rejected(xls([{ name: SI, data: stream([section([{ id: 2, value: lpstr('t'), offset: 4 }])]) }]), /outside the value area/);
    await rejected(xls([{ name: SI, data: stream([section([{ id: 2, value: lpstr('t'), offset: 0x7fffffff }])]) }]), /outside the value area/);
  });

  it('rejects truncated strings, blobs and thumbnails whose lengths run past the section', async () => {
    const longStr = new W().u16(0x1e).u16(0).u32(0x7fffffff).u8(65, 0).pad4().out();
    await rejected(xls([{ name: SI, data: stream([section([{ id: 2, value: longStr }])]) }]), /extends beyond its section/);
    const wide = new W().u16(0x1f).u16(0).u32(0x40000000).out();
    await rejected(xls([{ name: SI, data: stream([section([{ id: 4, value: wide }])]) }]), /extends beyond/);
    const cf = new W().u16(0x47).u16(0).u32(0x10000000).out();
    await rejected(xls([{ name: SI, data: stream([section([{ id: 0x11, value: cf }])]) }]), /extends beyond/);
  });

  it('rejects oversized heading-pair and title vectors in DocumentSummaryInformation', async () => {
    const pairs = new W().u16(0x100c).u16(0).u32(0x7ffffffe).out();
    await rejected(xls([{ name: DSI, data: stream([section([{ id: 0x0c, value: pairs }])], { fmtids: [FMTID_DSI] }) }]), /vector elements|extends beyond/);
    const titles = new W().u16(0x101e).u16(0).u32(20_000).out();
    await rejected(xls([{ name: DSI, data: stream([section([{ id: 0x0d, value: titles }])], { fmtids: [FMTID_DSI] }) }]), /too many vector elements/);
  });

  it('rejects an oversized custom-property dictionary and an inconsistent second set', async () => {
    const dict = new W().u32(5_000_000).out();
    const user = section([{ id: 1, value: i2(1252) }, { id: 0, value: dict }]);
    await rejected(xls([{ name: DSI, data: stream([section([{ id: 1, value: i2(1252) }]), user], { fmtids: [FMTID_DSI, FMTID_UD] }) }]), /dictionary has 5000000 entries/);
    const s0 = section([{ id: 1, value: i2(1252) }]);
    const bad = stream([s0, section([{ id: 1, value: i2(1252) }])], { fmtids: [FMTID_DSI, FMTID_UD] });
    new DataView(bad.buffer).setUint32(64, 4000, true);
    await rejected(xls([{ name: DSI, data: bad }]), /Offset1 4000 does not follow set 0/);
  });

  it('rejects two root-level streams that SheetJS name lookup cannot tell apart', async () => {
    const ok = stream([section([{ id: 2, value: lpstr('t') }])]);
    await rejected(xls([{ name: SI, data: ok }, { name: '\u0001SummaryInformation', data: ok }]), /more than one SummaryInformation/);
  });

  it('rejects a property-set stream above the 4 MiB stream limit', async () => {
    const big = new Uint8Array(PROPERTY_SET_LIMITS.maxStreamBytes + 1); big.set(stream([section([{ id: 2, value: lpstr('t') }])]));
    await rejected(xls([{ name: SI, data: big }]), /limit 4194304/);
  });

  it('maps names the way SheetJS CFB.find() does', () => {
    expect(propertySetKindOf('\u0005SummaryInformation')).toBe('SummaryInformation');
    expect(propertySetKindOf('\u0003sUMMARYiNFORMATION')).toBe('SummaryInformation');
    expect(propertySetKindOf('\u0005DocumentSummaryInformation')).toBe('DocumentSummaryInformation');
    expect(propertySetKindOf('Workbook')).toBeNull();
  });
});

describe('N2: ordinary metadata streams are preserved', () => {
  it('accepts a SummaryInformation with code page, strings, dates and counts', async () => {
    const si = stream([section([{ id: 1, value: i2(1252) }, { id: 2, value: lpstr('Title') }, { id: 4, value: lpstr('Raed') }, { id: 0x0c, value: filetime() }, { id: 0x0e, value: i4(1) }])]);
    expect(await run(xls([{ name: SI, data: si }]))).toEqual({ err: null, calls: 1 });
  });

  it('accepts a DocumentSummaryInformation with heading pairs, titles and a user-defined set', async () => {
    const pairs = new W().u16(0x100c).u16(0).u32(2).u16(0x1e).u16(0).u32(11).bytes([...new TextEncoder().encode('Worksheets'), 0]).pad4().u16(0x03).u16(0).u32(1).out();
    const titles = new W().u16(0x101e).u16(0).u32(1).u32(7).bytes([...new TextEncoder().encode('Sheet1'), 0]).pad4().out();
    const dict = new W().u32(1).u32(2).u32(8).bytes([...new TextEncoder().encode('Project'), 0]).out();
    const user = section([{ id: 1, value: i2(1252) }, { id: 0, value: dict }, { id: 2, value: lpstr('EXORCELL') }]);
    const dsi = stream([section([{ id: 1, value: i2(1252) }, { id: 0x0c, value: pairs }, { id: 0x0d, value: titles }]), user], { fmtids: [FMTID_DSI, FMTID_UD] });
    expect(() => validatePropertySetStream(dsi, 'DocumentSummaryInformation')).not.toThrow();
    expect(await run(xls([{ name: DSI, data: dsi }]))).toEqual({ err: null, calls: 1 });
  });

  it('accepts streams SheetJS abandons before reading counts (wrong byte order; NumSets 1 with Offset0 != 48)', async () => {
    const huge = auditStream(30_000_000);
    const wrongOrder = huge.slice(); wrongOrder[0] = 0xff; wrongOrder[1] = 0xfe;
    expect(() => validatePropertySetStream(wrongOrder, 'SummaryInformation')).not.toThrow();
    const offset = huge.slice(); new DataView(offset.buffer).setUint32(44, 53, true);
    expect(() => validatePropertySetStream(offset, 'SummaryInformation')).not.toThrow();
  });

  it('stops where SheetJS stops: properties after an unknown PIDSI id are never read', () => {
    const vec = new W().u16(0x100c).u16(0).u32(0x7ffffffe).out();
    // Sorted by offset, id 0xFF (unknown to SheetJS) comes first, so SheetJS throws before the vector.
    expect(() => validatePropertySetStream(stream([section([{ id: 0xff, value: i4(0) }, { id: 0x0c, value: vec }])], { fmtids: [FMTID_DSI] }), 'DocumentSummaryInformation')).not.toThrow();
    // The same vector first is read by SheetJS, so it is rejected.
    expect(() => validatePropertySetStream(stream([section([{ id: 0x0c, value: vec }, { id: 0xff, value: i4(0) }])], { fmtids: [FMTID_DSI] }), 'DocumentSummaryInformation')).toThrow(InvalidArchive);
  });
});

let XLSX: (SheetJsLike & { write: (wb: unknown, o: unknown) => ArrayBuffer; utils: any }) | null = null;
try { XLSX = (await import('xlsx')) as never; } catch { XLSX = null; }

describe.skipIf(XLSX === null)('N2 with the real SheetJS 0.20.3', () => {
  it('a SheetJS-written XLS with document and custom properties imports with one SheetJS call', async () => {
    const x = XLSX!;
    const wb = x.utils.book_new();
    x.utils.book_append_sheet(wb, x.utils.aoa_to_sheet([['a', 1], ['b', 2]]), 'Data');
    wb.Props = { Title: 'T', Author: 'A', Company: 'C', CreatedDate: new Date(Date.UTC(2026, 0, 1)) };
    wb.Custprops = { Project: 'EXORCELL', Reviewed: true, Count: 7, Ratio: 1.5 };
    const bytes = new Uint8Array(x.write(wb, { type: 'array', bookType: 'xls' }));
    let calls = 0;
    const { model } = await importWorkbook('p.xls', bytes, { read: (b, o) => { calls++; return x.read(b, o); } }, { trustedInAppReplica: true });
    expect(calls).toBe(1);
    expect(model.sheet('Data')!.getCell(1, 1)).toMatchObject({ value: 2 });
  });

  it('the stop-point case accepted above is harmless to the real parser', () => {
    const vec = new W().u16(0x100c).u16(0).u32(0x7ffffffe).out();
    const dsi = stream([section([{ id: 0xff, value: i4(0) }, { id: 0x0c, value: vec }])], { fmtids: [FMTID_DSI] });
    const t0 = Date.now();
    const wb = XLSX!.read(xls([{ name: DSI, data: dsi }]), { type: 'array' }) as SheetJsWorkbook & { Props?: Record<string, unknown> };
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(wb.Props?.HeadingPairs).toBeUndefined();
  });
});
