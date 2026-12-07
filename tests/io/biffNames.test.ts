// Defined-name and external-name text in legacy XLS. SheetJS 0.20.3 stringify_formula() turns a
// 5-byte PtgName into the defined name's full text (up to 255 characters) and a 7-byte PtgNameX
// into an external name or get_ixti_raw()'s external sheet-name string (up to 65,535 characters).
// Reproduced at 137a98b, both accepted by the byte-based Stage A budget: 500 formulas of 1,300
// PtgName tokens (3.9 MB) -> 166,399,500 characters; 2 formulas of 1,025 PtgNameX tokens (84 KB)
// -> 134,348,798. Stage A now charges every name token the text SheetJS will emit, at each point
// it stringifies a formula (cell, STRING, SHRFMLA master and dependents, ARRAY, NAME); PtgExp is
// accepted only as the first token of a cell formula; the stream must be tiled by its substreams.
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { FILE_LIMITS, InvalidArchive, LimitExceeded } from '../../src/io/limits.ts';
import { biffWorkbook, buildCfbEx } from './cfbBuilder.ts';

const le16 = (v: number) => [v & 255, (v >>> 8) & 255];
const le32 = (v: number) => [...le16(v & 0xffff), ...le16(v >>> 16)];
const rec = (id: number, body: number[]) => [...le16(id), ...le16(body.length), ...body];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** BIFF8 NAME (Lbl) record: name of cch single-byte characters, Ref = PtgInt 1. */
const lbl = (name: string, flags = 0) => rec(0x0018, [...le16(flags), 0, name.length, ...le16(3), 0, 0, 0, 0, 0, 0, 0, 0, 0, ...ascii(name), 0x1e, ...le16(1)]);
const ptgName = (idx: number) => [0x23, ...le32(idx)];
/** `terms` PtgName(idx) tokens joined by PtgAdd. */
const names = (terms: number, idx = 1) => [...ptgName(idx), ...Array.from({ length: terms - 1 }, () => [...ptgName(idx), 0x03]).flat()];
const formula = (r: number, c: number, rgce: number[]) => rec(0x0006, [...le16(r), ...le16(c), ...le16(15), ...new Array(8).fill(0), 0, 0, ...le32(0), ...le16(rgce.length), ...rgce]);
const dependent = (r: number, c: number, mr: number, mc: number) => formula(r, c, [0x01, ...le16(mr), ...le16(mc)]);
const shrfmla = (r1: number, r2: number, rgce: number[]) => rec(0x04bc, [...le16(r1), ...le16(r2), 0, 0, 0, 1, ...le16(rgce.length), ...rgce]);
const many = (n: number, f: (i: number) => number[]) => Array.from({ length: n }, (_, i) => f(i)).flat();

const xls = (sheets: number[][], globals: number[] = []) => buildCfbEx({ streams: [{ name: 'Workbook',
  data: biffWorkbook(0x0600, sheets.map((records, i) => ({ name: `Sheet${i + 1}`, records })), globals).data }] }).bytes;

function spy(): SheetJsLike & { calls: number } {
  const s = { calls: 0, read: (): SheetJsWorkbook => { s.calls++; return { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } }; } };
  return s;
}
async function run(bytes: Uint8Array, xl: SheetJsLike & { calls: number } = spy()): Promise<{ err: unknown; calls: number }> {
  const err = await importWorkbook('n.xls', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}
async function rejectedAt(bytes: Uint8Array, value?: number): Promise<void> {
  const { err, calls } = await run(bytes);
  expect(err).toBeInstanceOf(LimitExceeded);
  expect(err).toMatchObject({ stage: 'A', limit: 'formula-characters', max: FILE_LIMITS.maxFormulaCharacters, ...(value === undefined ? {} : { value }) });
  expect(calls).toBe(0);
}

const N255 = 'N'.repeat(255);
const N250 = 'M'.repeat(250);

describe('PtgName: defined-name text before SheetJS', () => {
  it('rejects the reproduced 500-formula workbook (SheetJS: 166,399,500 characters) with zero SheetJS calls', async () => {
    // 1,300 x 255 = 331,500 name characters per formula: the 13th formula crosses 4,000,000.
    await rejectedAt(xls([many(500, (i) => formula(i, 0, names(1300)))], lbl(N255)), 13 * (331_500 + 1_299) + 1);
  });

  it('counts each name and the visible plus separators at the exact boundary', async () => {
    const N249 = 'M'.repeat(249);
    // 16 x (1,000 x 249 name characters + 999 PtgAdd characters) = 3,999,984.
    expect(await run(xls([many(16, (i) => formula(i, 0, names(1000)))], lbl(N249)))).toEqual({ err: null, calls: 1 });
    await rejectedAt(xls([many(17, (i) => formula(i, 0, names(1000)))], lbl(N249)), 17 * 249_999 + 1);
  });

  it('resolves indexes exactly as SheetJS does, including unresolved, duplicate, _xlfn. and built-in names', async () => {
    const globals = [...lbl('short'), ...lbl(N250), ...lbl('_xlfn.' + 'X'.repeat(200)), ...lbl(String.fromCharCode(6), 0x20)];
    // idx 2 -> 250-character name plus 999 visible plus characters per formula.
    expect(await run(xls([many(15, (i) => formula(i, 0, names(1000, 2)))], globals))).toEqual({ err: null, calls: 1 });
    await rejectedAt(xls([many(16, (i) => formula(i, 0, names(1000, 2)))], globals), 16 * 250_999 + 4);
    // idx 3 -> "_xlfn." is stripped (200); 19 formulas pass, 20 include plus separators and exceed.
    expect(await run(xls([many(19, (i) => formula(i, 0, names(1000, 3)))], globals))).toEqual({ err: null, calls: 1 });
    await rejectedAt(xls([many(20, (i) => formula(i, 0, names(1000, 3)))], globals), 20 * 200_999 + 4);
    // An unresolved index is emitted as "SH33TJSNAME" + index: 999999 -> 17 characters.
    await rejectedAt(xls([many(223, (i) => formula(i, 0, names(1000, 999_999)))], globals), 223 * 17_999 + 4);
    expect(await run(xls([many(222, (i) => formula(i, 0, names(1000, 999_999)))], globals))).toEqual({ err: null, calls: 1 });
    // The same name twice is two entries; each index resolves to its own position.
    expect(await run(xls([[...formula(0, 0, names(1000, 2)), ...formula(1, 0, names(10, 4))]], [...lbl(N255), ...lbl(N255), ...lbl('a'), ...lbl('b')])))
      .toEqual({ err: null, calls: 1 });
  });

  it('charges shared-formula dependents with the master text, workbook-wide', async () => {
    // Master SHRFMLA of 1,000 x 250 characters; each dependent (PtgExp) is stringified with it.
    const master = [...formula(0, 0, [0x01, ...le16(0), ...le16(0)]), ...shrfmla(0, 20, names(1000))];
    expect(await run(xls([[...master, ...many(14, (i) => dependent(i + 1, 0, 0, 0))]], lbl(N250)))).toEqual({ err: null, calls: 1 });
    await rejectedAt(xls([[...master, ...many(15, (i) => dependent(i + 1, 0, 0, 0))]], lbl(N250)), 16 * 250_999 + 1);
    // sharedf is workbook-wide: dependents in a later sheet still expand the first sheet's master.
    await rejectedAt(xls([master, many(15, (i) => dependent(i + 1, 0, 0, 0))], lbl(N250)), 16 * 250_999 + 1);
    // A PtgExp whose master does not exist is not stringified (SheetJS sets only .F).
    expect(await run(xls([many(40, (i) => dependent(i, 0, 5000, 0))], lbl(N250)))).toEqual({ err: null, calls: 1 });
  });

  it('rejects PtgExp outside the first token of a cell formula (no nested shared-formula expansion)', async () => {
    const exp = [0x01, ...le16(0), ...le16(0)];
    const cases = [
      [...formula(0, 0, exp), ...shrfmla(0, 0, [0x24, ...le16(0), ...le16(0xc000)]), ...formula(1, 0, exp), ...shrfmla(1, 1, [...exp, ...exp, 0x03])], // chain
      formula(0, 0, [0x1e, ...le16(1), ...exp, 0x03]),                                                                                                // second token
    ];
    for (const records of cases) {
      const { err, calls } = await run(xls([records]));
      expect(err).toBeInstanceOf(InvalidArchive);
      expect((err as Error).message).toMatch(/PtgExp/);
      expect(calls).toBe(0);
    }
    const inName = rec(0x0018, [0, 0, 0, 1, ...le16(5), 0, 0, 0, 0, 0, 0, 0, 0, 0, 65, ...exp]);
    const named = await run(xls([[]], inName));
    expect((named.err as Error).message).toMatch(/NAME: .*PtgExp/);
    expect(named.calls).toBe(0);
  });

  it('rejects a CONTINUE that SheetJS would merge into a NAME record', async () => {
    const { err, calls } = await run(xls([[]], [...lbl(N250), ...rec(0x0812, [0x12, 0x08, 0, 0])]));
    expect(err).toBeInstanceOf(InvalidArchive);
    expect(calls).toBe(0);
  });
});

/** External SupBook (virtPath "x") whose one sheet name has `l` characters, plus one ExternSheet XTI. */
function externalBook(l: number): number[] {
  const payload = [...le16(1), ...le16(1), 0, 0x78, ...le16(l), 0, ...new Array(l).fill(0x53)];
  const out = rec(0x01ae, payload.slice(0, 8224));
  for (let at = 8224; at < payload.length; at += 8223) out.push(...rec(0x003c, [0, ...payload.slice(at, at + 8223)]));
  return [...out, ...rec(0x0017, [...le16(1), ...le16(0), ...le16(0), ...le16(0)])];
}
const ptgNameX = (ixti: number, idx: number) => [0x39, ...le16(ixti), ...le32(idx)];

describe('PtgNameX: external-name text before SheetJS', () => {
  it('rejects the reproduced external sheet-name expansion (SheetJS: 134,348,798 characters) with zero SheetJS calls', async () => {
    const rgce = [...ptgNameX(0, 1), ...Array.from({ length: 1024 }, () => [...ptgNameX(0, 1), 0x03]).flat()];
    await rejectedAt(xls([many(2, (i) => formula(i, 0, rgce))], externalBook(65_535)));
  });

  it('charges the declared rgst count, not the SupBook byte length (3 KB, 80 tokens; SheetJS: 5,242,879 characters)', async () => {
    // rgst[0] declares 65,535 characters but the record ends (SheetJS reads U+0000), or the
    // declaration arrives in a ContinueBigName record merged into the SupBook.
    const header = [...le16(1), ...le16(1), 0, 0x78];
    const xti = rec(0x0017, [...le16(1), ...le16(0), ...le16(0), ...le16(0)]);
    const rgce = [...ptgNameX(0, 1), ...Array.from({ length: 79 }, () => [...ptgNameX(0, 1), 0x03]).flat()];
    const overrun = xls([formula(0, 0, rgce)], [...rec(0x01ae, [...header, ...le16(65_535), 0]), ...xti]);
    expect(overrun.length).toBe(3072);
    await rejectedAt(overrun, 80 * 65_535 + 79);
    await rejectedAt(xls([formula(0, 0, rgce)], [...rec(0x01ae, header), ...rec(0x043c, [...le16(65_535), 0]), ...xti]), 80 * 65_535 + 79);
  });

  it('charges a short external name conservatively: 21 per token plus visible PtgAdd separators (actual 8), 181 x 1,000 pass, 182 do not', async () => {
    const rgce = [...ptgNameX(0, 1), ...Array.from({ length: 999 }, () => [...ptgNameX(0, 1), 0x03]).flat()];
    // max(rgst piece "SSSSSSSS", "Sheet1"-or-"undefined" prefix + "!" + "SH33TJSERRX") = 21.
    expect(await run(xls([many(181, (i) => formula(i, 0, rgce))], externalBook(8)))).toEqual({ err: null, calls: 1 });
    await rejectedAt(xls([many(182, (i) => formula(i, 0, rgce))], externalBook(8)), 182 * 21_999);
  });

  it('accepts add-in function names (ExternName text, as Analysis ToolPak workbooks use)', async () => {
    const addin = [...rec(0x01ae, [...le16(1), ...le16(0x3a01)]), ...rec(0x0023, [0, 0, 0, 0, 0, 0, 7, 0, ...ascii('EOMONTH'), 0, 0])];
    expect(await run(xls([many(2000, (i) => formula(i, 0, ptgNameX(0, 1)))], addin))).toEqual({ err: null, calls: 1 });
  });
});

describe('workbook stream tiling', () => {
  const tiled = (mutate: (data: Uint8Array, globalsEnd: number, bound: number[]) => Uint8Array) => {
    const w = biffWorkbook(0x0600, [{ name: 'Sheet1', records: formula(0, 0, [0x1e, ...le16(1)]) }]);
    return buildCfbEx({ streams: [{ name: 'Workbook', data: mutate(w.data, w.globalsEnd, w.bound) }] }).bytes;
  };
  it('rejects records SheetJS would parse in a gap or after the last substream (no BoundSheet points there)', async () => {
    const hidden = [...rec(0x0809, [0, 6, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), ...formula(0, 0, names(10)), ...rec(0x000a, [])];
    const gap = tiled((data, end, bound) => {
      const out = new Uint8Array([...data.subarray(0, end), ...hidden, ...data.subarray(end)]);
      const pos = end + hidden.length;
      out.set([pos & 255, (pos >> 8) & 255, (pos >> 16) & 255, pos >>> 24], bound[0] + 4);
      return out;
    });
    for (const bytes of [gap, tiled((data) => new Uint8Array([...data, ...hidden]))]) {
      const { err, calls } = await run(bytes);
      expect(err).toBeInstanceOf(InvalidArchive);
      expect(calls).toBe(0);
    }
  });
  it('accepts zero padding after the last substream (as 60 corpus files have)', async () => {
    expect(await run(tiled((data) => new Uint8Array([...data, ...new Array(1729).fill(0)])))).toEqual({ err: null, calls: 1 });
  });
});

let XLSX: SheetJsLike | null = null;
try { XLSX = (await import('xlsx')) as never; } catch { XLSX = null; }

describe.skipIf(XLSX === null)('defined names with the real SheetJS 0.20.3', () => {
  async function actual(bytes: Uint8Array): Promise<{ err: unknown; calls: number; chars: number }> {
    let chars = 0;
    const counted: SheetJsLike & { calls: number } = {
      calls: 0,
      read: (b, o) => {
        counted.calls++;
        const wb = XLSX!.read(b, o);
        for (const n of wb.SheetNames) for (const row of (wb.Sheets[n] as { '!data': ({ f?: string } | undefined)[][] })['!data'] ?? []) for (const c of row ?? []) chars += c?.f?.length ?? 0;
        return wb;
      },
    };
    const { err, calls } = await run(bytes, counted);
    return { err, calls, chars };
  }

  it('a near-boundary defined-name workbook is accepted end to end (3,993,588 characters)', async () => {
    expect(await actual(xls([many(12, (i) => formula(i, 0, names(1300)))], lbl(N255)))).toEqual({ err: null, calls: 1, chars: 3_993_588 });
  });

  it('a short external-SupBook name produces no more text than Stage A charged (640 name characters, charged 1,680)', async () => {
    const rgce = [...ptgNameX(0, 1), ...Array.from({ length: 79 }, () => [...ptgNameX(0, 1), 0x03]).flat()];
    expect(await actual(xls([formula(0, 0, rgce)], externalBook(8)))).toEqual({ err: null, calls: 1, chars: 80 * 8 + 79 });
  });

  it('add-in names produce the text Stage A charged', async () => {
    const addin = [...rec(0x01ae, [...le16(1), ...le16(0x3a01)]), ...rec(0x0023, [0, 0, 0, 0, 0, 0, 7, 0, ...ascii('EOMONTH'), 0, 0])];
    expect(await actual(xls([many(3, (i) => formula(i, 0, ptgNameX(0, 1)))], addin))).toEqual({ err: null, calls: 1, chars: 21 });
  });
});
