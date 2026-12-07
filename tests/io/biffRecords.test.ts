// BIFF records whose counts or ranges drive SheetJS 0.20.3 loops independently of the record length.
// Each unsafe case is rejected before SheetJS (zero calls); legitimate shapes are still accepted.
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { BIFF_PREFLIGHT_LIMITS, InvalidArchive, LimitExceeded } from '../../src/io/limits.ts';
import { biffWorkbook, buildCfbEx } from './cfbBuilder.ts';

const le16 = (v: number) => [v & 255, (v >>> 8) & 255];
const le32 = (v: number) => [...le16(v & 0xffff), ...le16(v >>> 16)];
const rec = (id: number, body: number[]) => [...le16(id), ...le16(body.length), ...body];
const ref8 = (r1: number, r2: number, c1: number, c2: number) => [...le16(r1), ...le16(r2), ...le16(c1), ...le16(c2)];
const number = (r: number, c: number) => rec(0x0203, [...le16(r), ...le16(c), ...le16(15), ...new Array(8).fill(0)]);
const STDLINK = [0xd0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0x00, 0xaa, 0x00, 0x4b, 0xa9, 0x0b];
const URL_MONIKER = [0xe0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0x00, 0xaa, 0x00, 0x4b, 0xa9, 0x0b, ...le32(4), 120, 0, 0, 0];
const hlink = (r1: number, r2: number, c1: number, c2: number) => rec(0x01b8, [...ref8(r1, r2, c1, c2), ...STDLINK, ...le32(2), ...le32(3), ...URL_MONIKER]);
const tooltip = (r1: number, r2: number, c1: number, c2: number) => rec(0x0800, [...le16(0x0800), ...ref8(r1, r2, c1, c2), 65, 0, 0, 0]);
const formula = (r: number, c: number) => rec(0x0006, [...le16(r), ...le16(c), ...le16(15), ...new Array(8).fill(0), 0, 0, ...le32(0), ...le16(3), 0x1e, 1, 0]);
const array = (r: number, c: number) => rec(0x0221, [...le16(r), ...le16(r), c, c, 0, 0, ...le32(0), ...le16(3), 0x1e, 1, 0]);

const xls = (sheetRecords: number[], opts: { globals?: number[]; dt?: number } = {}) =>
  buildCfbEx({ streams: [{ name: 'Workbook', data: biffWorkbook(0x0600, [{ name: 'Sheet1', records: sheetRecords, dt: opts.dt }], opts.globals ?? []).data }] }).bytes;

function spy(): SheetJsLike & { calls: number } {
  const s = { calls: 0, read: (): SheetJsWorkbook => { s.calls++; return { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } }; } };
  return s;
}
async function run(bytes: Uint8Array): Promise<{ err: unknown; calls: number }> {
  const xl = spy();
  const err = await importWorkbook('b.xls', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}
async function rejected(bytes: Uint8Array, check: (err: unknown) => void): Promise<void> {
  const { err, calls } = await run(bytes);
  check(err);
  expect(calls).toBe(0);
}
const invalid = (re: RegExp) => (err: unknown) => { expect(err).toBeInstanceOf(InvalidArchive); expect((err as Error).message).toMatch(re); };
const limit = (name: string) => (err: unknown) => {
  if (!(err instanceof LimitExceeded)) throw new Error(`Expected LimitExceeded(${name}), received ${err instanceof Error ? err.message : String(err)}`);
  expect(err).toMatchObject({ stage: 'A', limit: name });
};
const many = (n: number, f: (i: number) => number[]) => Array.from({ length: n }, (_, i) => f(i)).flat();

describe('EXTERNSHEET (0x0017)', () => {
  const externSheet = (count: number) => {
    const entries: number[] = [];
    for (let i = 0; i < count; i++) entries.push(...le16(0), ...le16(0), ...le16(0));
    return rec(0x0017, [...le16(count), ...entries]);
  };

  it('accepts the exact 100,000-XTI boundary and rejects one more before SheetJS', async () => {
    const atLimit = Array.from({ length: 100 }, () => externSheet(1_000)).flat();
    expect(await run(xls([], { globals: atLimit }))).toEqual({ err: null, calls: 1 });
    const over = Array.from({ length: 101 }, () => externSheet(1_000)).flat();
    await rejected(xls([], { globals: over }), limit('biff-external-sheet-refs'));
    expect(BIFF_PREFLIGHT_LIMITS.maxExternalSheetRefs).toBe(100_000);
  });

  it('rejects a BIFF8 XTI count that does not match its record length', async () => {
    const malformed = rec(0x0017, [...le16(2), ...le16(0), ...le16(0), ...le16(0)]);
    await rejected(xls([], { globals: malformed }), invalid(/EXTERNSHEET declares 2 XTI entries/));
  });
});

describe('XFExt (0x087D)', () => {
  const property = () => [...le16(0x0e), ...le16(6), ...le16(0)];
  const xfext = (count: number) => rec(0x087d, [...le16(0x087d), ...new Array(10).fill(0), ...le16(0), ...le16(0), ...le16(0), ...le16(count), ...many(count, property)]);
  it('accepts exactly 50,000 XFExt records and rejects the next before SheetJS', async () => {
    expect(await run(xls(many(50_000, () => xfext(0))))).toEqual({ err: null, calls: 1 });
    await rejected(xls(many(50_001, () => xfext(0))), limit('biff-xfext-records'));
    expect(BIFF_PREFLIGHT_LIMITS.maxXfExtRecords).toBe(50_000);
  });
  it('accepts exactly 100,000 extension properties and rejects the next before SheetJS', async () => {
    expect(await run(xls(many(1_000, () => xfext(100))))).toEqual({ err: null, calls: 1 });
    await rejected(xls(many(1_001, () => xfext(100))), limit('biff-xfext-properties'));
    expect(BIFF_PREFLIGHT_LIMITS.maxXfExtProperties).toBe(100_000);
  });
  it('rejects malformed property counts, sizes and types before SheetJS', async () => {
    const header = [...le16(0x087d), ...new Array(10).fill(0), ...le16(0), ...le16(0), ...le16(0)];
    await rejected(xls(rec(0x087d, [...header, ...le16(1)])), invalid(/XFExt declares 1 extension properties/));
    await rejected(xls(rec(0x087d, [...header, ...le16(1), ...le16(0x0e), ...le16(3)])), invalid(/XFExt property 1 has invalid size 3/));
    await rejected(xls(rec(0x087d, [...header, ...le16(1), ...le16(0xff), ...le16(4)])), invalid(/unsupported extension property type/));
  });
});

describe('MERGEDCELLS (0x00E5)', () => {
  it('rejects a declared range count that the record does not hold (3 KB -> 1.5 GB in SheetJS)', async () => {
    await rejected(xls(many(10, () => rec(0x00e5, le16(65535)))), invalid(/MERGEDCELLS declares 65535 ranges but holds 0/));
  });
  it('rejects merged ranges outside the sheet grid or reversed', async () => {
    await rejected(xls(rec(0x00e5, [...le16(1), ...ref8(0, 1, 0, 256)])), invalid(/invalid MERGEDCELLS range/));
    await rejected(xls(rec(0x00e5, [...le16(1), ...ref8(5, 1, 0, 1)])), invalid(/invalid MERGEDCELLS range/));
  });
  it('enforces the cumulative merged-range budget and accepts ordinary merges', async () => {
    const block = rec(0x00e5, [...le16(1000), ...many(1000, (i) => ref8(i, i, 0, 1))]);
    expect(await run(xls([...number(0, 0), ...block, ...block]))).toEqual({ err: null, calls: 1 });
    await rejected(xls(many(101, () => block)), limit('biff-merge-ranges'));
    expect(BIFF_PREFLIGHT_LIMITS.maxMergeRanges).toBe(100_000);
  });
});

describe('PALETTE (0x0092) and CLRTCLIENT (0x105C)', () => {
  it('rejects colour counts that do not match the record length', async () => {
    await rejected(xls(rec(0x0092, le16(65535))), invalid(/declares 65535 colours/));
    await rejected(xls(rec(0x105c, le16(65535))), invalid(/declares 65535 colours/));
    await rejected(xls([], { globals: rec(0x0092, [...le16(57), ...new Array(57 * 4).fill(0)]) }), invalid(/declares 57 colours/));
  });
  it('accepts a full 56-colour palette in the workbook globals', async () => {
    expect(await run(xls(number(0, 0), { globals: rec(0x0092, [...le16(56), ...new Array(56 * 4).fill(0)]) }))).toEqual({ err: null, calls: 1 });
  });
});

describe('HLINK (0x01B8) and HLinkTooltip (0x0800)', () => {
  it('rejects ranges outside the BIFF8 grid (one record cost SheetJS 28 s)', async () => {
    await rejected(xls([...number(0, 0), ...hlink(0, 65535, 0, 65535)]), invalid(/invalid HLINK range/));
    await rejected(xls([...number(0, 0), ...tooltip(0, 65535, 0, 300)]), invalid(/invalid HLinkTooltip range/));
  });
  it('budgets the cells every hyperlink range covers, in any substream including the globals', async () => {
    await rejected(xls([...number(0, 0), ...hlink(0, 65535, 0, 255)]), limit('biff-hyperlink-cells'));
    await rejected(xls(number(0, 0), { globals: [...hlink(0, 999, 0, 49), ...hlink(0, 999, 0, 49), ...hlink(0, 0, 0, 0)] }), limit('biff-hyperlink-cells'));
    await rejected(xls(many(3, () => hlink(0, 999, 0, 49)), { dt: 2 }), limit('biff-hyperlink-cells'));
  });
  it('accepts ordinary single-cell and small-range hyperlinks', async () => {
    expect(await run(xls([...number(0, 0), ...hlink(0, 0, 0, 0), ...tooltip(0, 0, 0, 0), ...hlink(1, 10, 0, 3)]))).toEqual({ err: null, calls: 1 });
  });
});

describe('ARRAY x FORMULA work and legacy cell record ids', () => {
  it('rejects substreams whose array-formula scan grows past the budget (120k x 120k took 155 s)', async () => {
    const records = [...many(6000, (i) => array(0, 2 + (i % 3))), ...many(6000, (i) => formula(1 + (i >> 1), i & 1))];
    await rejected(xls(records), limit('biff-array-formula-scan'));
  });
  it('accepts a sheet with a few array formulas and many ordinary formulas', async () => {
    expect(await run(xls([...many(10, (i) => array(0, 2 + i)), ...many(2000, (i) => formula(1 + i, 0))]))).toEqual({ err: null, calls: 1 });
  });
  it('counts BIFF2-4 cell ids that SheetJS honours inside BIFF8 streams (they bypassed the budgets)', async () => {
    const biff2num = (r: number, c: number) => rec(0x0003, [...le16(r), ...le16(c), 0, 0, 0, ...new Array(8).fill(0)]);
    await rejected(xls(many(2000, (i) => biff2num(i, 255))), limit('biff-dense-slots'));
    const f406 = (r: number, c: number) => rec(0x0406, [...le16(r), ...le16(c), ...le16(15), ...new Array(8).fill(0), 0, 0, ...le32(0), ...le16(3), 0x1e, 1, 0]);
    await rejected(xls(many(2000, (i) => f406(i, 200))), limit('biff-dense-slots'));
    await rejected(xls([...biff2num(0, 0), ...biff2num(0, 0)]), invalid(/duplicate cell record/));
  });
  it('rejects cell records in the workbook globals', async () => {
    await rejected(xls(number(0, 0), { globals: number(5, 5) }), invalid(/cell record 0x203 in the workbook globals/));
  });
  it('budgets cached-value cells of chart sheets', async () => {
    await rejected(xls(many(2000, (i) => number(i, 255)), { dt: 2 }), limit('biff-dense-slots'));
  });
});

describe('CONTINUE records merged by SheetJS slurp()', () => {
  const mulrk = (row: number, cells: number) => {
    const body = [...le16(row), ...le16(0)];
    for (let i = 0; i < cells; i++) body.push(...le16(15), ...le32(0x3ff00002));
    return rec(0x00bd, [...body, ...le16(cells - 1)]);
  };
  it('rejects a CONTINUE after a length-checked record (MULRK continued to 2.6M cells cost +1,089 MiB)', async () => {
    const payload = many(1000, () => [...le16(15), ...le32(0x3ff00002)]);
    payload.splice(payload.length - 2, 2, ...le16(1001));
    await rejected(xls([...mulrk(0, 2), ...rec(0x003c, payload)]), invalid(/CONTINUE record after record 0xbd/));
    for (const id of [0x0812, 0x0875, 0x087f]) await rejected(xls([...number(0, 0), ...rec(id, [1, 2, 3, 4])]), invalid(/CONTINUE record after record 0x203/));
    await rejected(xls(number(0, 0), { globals: [...rec(0x0092, [...le16(1), 0, 0, 0, 0]), ...rec(0x0812, [0, 0, 0, 0])] }), invalid(/CONTINUE record after record 0x92/));
  });
  it('still accepts continued TXO, STRING and drawing records as Excel writes them', async () => {
    const txo = rec(0x01b6, [...le16(0x0212), ...new Array(6).fill(0), ...le16(4), ...le16(16), ...le16(0), ...le16(0), ...le32(0)]);
    expect(await run(xls([...number(0, 0), ...rec(0x00ec, new Array(16).fill(0)), ...rec(0x003c, new Array(100).fill(0)), ...txo, ...rec(0x003c, [0, 65, 66, 67, 68]), ...rec(0x003c, new Array(16).fill(0))]))).toEqual({ err: null, calls: 1 });
  });
  it('caps a CONTINUE run at 1 MiB in a sheet and 8 MiB in the globals', async () => {
    const run8k = (n: number) => many(n, () => rec(0x003c, new Array(8224).fill(0)));
    await rejected(xls([...number(0, 0), ...rec(0x00ec, new Array(16).fill(0)), ...run8k(128)]), limit('biff-continue-run'));
    expect(await run(xls([...number(0, 0), ...rec(0x00ec, new Array(16).fill(0)), ...run8k(127)]))).toEqual({ err: null, calls: 1 });
    await rejected(xls(number(0, 0), { globals: [...rec(0x00eb, new Array(16).fill(0)), ...run8k(1021)] }), limit('biff-continue-run'));
    expect(BIFF_PREFLIGHT_LIMITS.maxContinueRunBytesSheet).toBe(1024 * 1024);
  }, 60_000);
});

describe('formula token volume (SheetJS stringifies a shared formula for every dependent cell)', () => {
  const ptgExp = (r: number, c: number) => rec(0x0006, [...le16(r), ...le16(c), ...le16(15), ...new Array(8).fill(0), 0, 0, ...le32(0), ...le16(5), 0x01, ...le16(0), ...le16(0)]);
  const shrfmla = (rgce: number[]) => rec(0x04bc, [...le16(0), ...le16(65535), 0, 3, 0, 0, ...le16(rgce.length), ...rgce]);
  const silent = (count: number) => many(count, () => [0x19, 0x40, 0, 0]); // PtgAttrSpace, cch=0: four bytes, no formula text
  it('rejects shared-formula expansion beyond the 8 MB byte budget without charging hidden tokens as text', async () => {
    const master = silent(1_000); // 4,000 token bytes, zero rendered characters
    expect(await run(xls([...ptgExp(0, 0), ...shrfmla(master), ...many(1_995, (i) => ptgExp(1 + i, 0))]))).toEqual({ err: null, calls: 1 });
    await rejected(xls([...ptgExp(0, 0), ...shrfmla(master), ...many(1_996, (i) => ptgExp(1 + i, 0))]), limit('biff-formula-bytes'));
  });
  it('charges ordinary tokens and shared-formula expansion to one independent byte ceiling', async () => {
    const body = silent(2_000); // 8,000 token bytes per FORMULA record, below the BIFF8 record payload limit.
    const ordinary = many(64, (i) => rec(0x0006, [
      ...le16(2_000 + i), ...le16(0), ...le16(15), ...new Array(8).fill(0), 0, 0, ...le32(0), ...le16(body.length), ...body,
    ])); // 512,000 ordinary formula-token bytes; 64 individually valid BIFF records.
    const master = silent(1_000); // 4,000 token bytes, expanded for each PtgExp cell.
    const shared = [...ptgExp(0, 0), ...shrfmla(master), ...many(1_875, (i) => ptgExp(1 + i, 0))];
    await rejected(xls([...ordinary, ...shared]), limit('biff-formula-bytes'));
    expect(await run(xls(ordinary))).toEqual({ err: null, calls: 1 }); // ordinary portion alone is below 8 MB.
  }, 60_000);
  it('accepts many short shared-formula dependents', async () => {
    const master = [0x24, ...le16(0), ...le16(1), 0x24, ...le16(0), ...le16(2), 0x03];
    expect(await run(xls([...ptgExp(0, 0), ...shrfmla(master), ...many(20_000, (i) => ptgExp(1 + (i % 60000), Math.floor(i / 60000)))]))).toEqual({ err: null, calls: 1 });
    expect(BIFF_PREFLIGHT_LIMITS.maxFormulaBytes).toBe(8_000_000);
  });
});

let XLSX: (SheetJsLike & { write: (wb: unknown, o: unknown) => ArrayBuffer; utils: any }) | null = null;
try { XLSX = (await import('xlsx')) as never; } catch { XLSX = null; }

describe.skipIf(XLSX === null)('BIFF record checks with the real SheetJS 0.20.3', () => {
  it('a SheetJS-written XLS with merges and a hyperlink imports with one SheetJS call', async () => {
    const x = XLSX!;
    const ws = x.utils.aoa_to_sheet([['a', 'b', 'c'], [1, 2, 3], [4, 5, 6]]);
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }];
    (ws.C1 as { l?: unknown }).l = { Target: 'https://example.invalid/', Tooltip: 'tip' };
    const wb = x.utils.book_new();
    x.utils.book_append_sheet(wb, ws, 'Data');
    const bytes = new Uint8Array(x.write(wb, { type: 'array', bookType: 'xls' }));
    let calls = 0;
    const { model } = await importWorkbook('m.xls', bytes, { read: (b, o) => { calls++; return x.read(b, o); } }, { trustedInAppReplica: true });
    expect(calls).toBe(1);
    expect(model.sheet('Data')!.getCell(2, 2)).toMatchObject({ value: 6 });
  });
});
