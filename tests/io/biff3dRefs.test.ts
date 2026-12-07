// 3-D reference text in legacy XLS. SheetJS 0.20.3 stringify_formula() turns a 7-byte PtgRef3d or
// 11-byte PtgArea3d (18 / 21 bytes in BIFF5) into get_ixti() + "!" + the reference. get_ixti()
// quotes get_ixti_raw()'s sheet text with formula_quote_sheet_name() ("'" + apostrophes doubled +
// "'"); for an external SupBook that text is rgst[itab], up to 65,535 characters, and SheetJS keeps
// the declared count even when the record ends early. Reproduced at 5ff3866: one formula of 40
// 3-D tokens against a 65,535-apostrophe external sheet name (68 KB file) was charged 0 by Stage A
// and produced 5,243,119 characters in SheetJS, rejected only by Stage B. Stage A now charges the
// exact text of each 3-D token (PtgRefErr3d / PtgAreaErr3d emit the fixed "#REF!").
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { FILE_LIMITS, LimitExceeded } from '../../src/io/limits.ts';
import { biffWorkbook, buildCfbEx } from './cfbBuilder.ts';

const le16 = (v: number) => [v & 255, (v >>> 8) & 255];
const le32 = (v: number) => [...le16(v & 0xffff), ...le16(v >>> 16)];
const rec = (id: number, body: number[]) => [...le16(id), ...le16(body.length), ...body];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const formula = (r: number, rgce: number[]) => rec(0x0006, [...le16(r), ...le16(0), ...le16(15), ...new Array(8).fill(0), 0, 0, ...le32(0), ...le16(rgce.length), ...rgce]);
const many = (n: number, f: (i: number) => number[]) => Array.from({ length: n }, (_, i) => f(i)).flat();
/** `terms` tokens joined by PtgAdd. */
const sum = (terms: number, token: (i: number) => number[]) => [...token(0), ...many(terms - 1, (i) => [...token(i + 1), 0x03])];

const REL = 0xc000; // column field: column 0, relative row and column
const ref3d = (ixti: number, row = 0, col = REL) => [0x3a, ...le16(ixti), ...le16(row), ...le16(col)];
const area3d = (ixti: number, r1 = 0, r2 = 9, c1 = REL, c2 = REL | 3) => [0x3b, ...le16(ixti), ...le16(r1), ...le16(r2), ...le16(c1), ...le16(c2)];
const externSheet = (xti: [number, number, number][]) => rec(0x0017, [...le16(xti.length), ...xti.flatMap(([b, a, z]) => [...le16(b), ...le16(a & 0xffff), ...le16(z & 0xffff)])]);

/** External SupBook (virtPath "x") whose one sheet name is `l` copies of `ch`, split over CONTINUE records. */
function externalBook(l: number, ch = 0x27): number[] {
  const payload = [...le16(1), ...le16(1), 0, 0x78, ...le16(l), 0, ...new Array(l).fill(ch)];
  const out = rec(0x01ae, payload.slice(0, 8224));
  for (let at = 8224; at < payload.length; at += 8223) out.push(...rec(0x003c, [0, ...payload.slice(at, at + 8223)]));
  return out;
}

const xls = (sheets: { name: string; records: number[] }[], globals: number[], version = 0x0600) =>
  buildCfbEx({ streams: [{ name: 'Workbook', data: biffWorkbook(version, sheets, globals).data }] }).bytes;
const one = (records: number[], globals: number[], version = 0x0600) => xls([{ name: 'Sheet1', records }], globals, version);

function spy(): SheetJsLike & { calls: number } {
  const s = { calls: 0, read: (): SheetJsWorkbook => { s.calls++; return { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } }; } };
  return s;
}
async function run(bytes: Uint8Array, xl: SheetJsLike & { calls: number } = spy()): Promise<{ err: unknown; calls: number }> {
  const err = await importWorkbook('r.xls', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}
async function rejectedAt(bytes: Uint8Array, value: number): Promise<void> {
  const { err, calls } = await run(bytes);
  expect(err).toBeInstanceOf(LimitExceeded);
  expect(err).toMatchObject({ stage: 'A', limit: 'formula-characters', max: FILE_LIMITS.maxFormulaCharacters, value });
  expect(calls).toBe(0);
}

// 65,535 apostrophes quoted: 2 x 65,535 + 2 = 131,072; "!A1" -> 131,075; "!A1:D10" -> 131,079.
const QUOTED_MAX = 131_072;
const external = [...externalBook(65_535), ...externSheet([[0, 0, 0]])];

describe('PtgRef3d / PtgArea3d: 3-D reference text before SheetJS', () => {
  it('rejects the reproduced workbook (SheetJS: 5,243,119 characters) with zero SheetJS calls', async () => {
    const rgce = sum(40, (i) => (i % 2 ? area3d(0) : ref3d(0)));
    await rejectedAt(one(formula(0, rgce), external), 20 * (QUOTED_MAX + 3) + 20 * (QUOTED_MAX + 7) + 39);
  });

  it('charges each token type exactly, including quoting and the "!" separator', async () => {
    expect(await run(one(formula(0, sum(30, () => ref3d(0))), external))).toEqual({ err: null, calls: 1 });
    await rejectedAt(one(formula(0, sum(31, () => ref3d(0))), external), 31 * (QUOTED_MAX + 3) + 30);
    expect(await run(one(formula(0, sum(30, () => area3d(0))), external))).toEqual({ err: null, calls: 1 });
    await rejectedAt(one(formula(0, sum(31, () => area3d(0))), external), 31 * (QUOTED_MAX + 7) + 30);
  });

  it('charges declared sheet-name characters a record does not hold, and rgst data in ContinueBigName (0x043C)', async () => {
    // rgst[0] declares 65,535 characters but the record ends: SheetJS emits 65,535 U+0000 -> quoted 65,537.
    const header = [...le16(1), ...le16(1), 0, 0x78];
    const overrun = [...rec(0x01ae, [...header, ...le16(65_535), 0]), ...externSheet([[0, 0, 0]])];
    const bigName = [...rec(0x01ae, header), ...rec(0x043c, [...le16(65_535), 0]), ...externSheet([[0, 0, 0]])];
    for (const globals of [overrun, bigName]) await rejectedAt(one(formula(0, sum(62, () => ref3d(0))), globals), 62 * 65_540 + 61);
  });

  it('charges internal sheet names and formula operators exactly (250 x 15,999 passes, 251 does not)', async () => {
    const sheets = (n: number) => [{ name: 'Sheet1', records: many(n, (i) => formula(i, sum(1000, () => ref3d(0, 1, 1)))) }, { name: "It's Q1", records: [] }];
    const internal = [...rec(0x01ae, [...le16(2), ...le16(0x0401)]), ...externSheet([[0, 1, 1]])];
    // "'It''s Q1'!$B$2" = 15 characters per token, 1,000 tokens per formula.
    expect(await run(xls(sheets(250), internal))).toEqual({ err: null, calls: 1 });
    await rejectedAt(xls(sheets(251), internal), 251 * 15_999);
  });

  it('charges BIFF5 ExternSheet strings (255 apostrophes: 512 + "!A1" per token)', async () => {
    const biff5 = rec(0x0017, [255, ...new Array(255).fill(0x27)]);
    const ref5 = [0x3a, ...le16(1), ...new Array(12).fill(0), ...le16(REL), 0];
    const sheet = (n: number) => many(n, (i) => formula(i, sum(100, () => ref5)));
    expect(await run(one(sheet(77), biff5, 0x0500))).toEqual({ err: null, calls: 1 });
    await rejectedAt(one(sheet(78), biff5, 0x0500), 78 * (100 * 515 + 99));
  });
});

let XLSX: SheetJsLike | null = null;
try { XLSX = (await import('xlsx')) as never; } catch { XLSX = null; }

describe.skipIf(XLSX === null)('3-D references with the real SheetJS 0.20.3', () => {
  async function formulas(bytes: Uint8Array): Promise<{ err: unknown; calls: number; f: string[] }> {
    const f: string[] = [];
    const counted: SheetJsLike & { calls: number } = {
      calls: 0,
      read: (b, o) => {
        counted.calls++;
        const wb = XLSX!.read(b, o);
        for (const n of wb.SheetNames) for (const row of (wb.Sheets[n] as { '!data': ({ f?: string } | undefined)[][] })['!data'] ?? []) for (const c of row ?? []) if (c?.f) f.push(c.f);
        return wb;
      },
    };
    const { err, calls } = await run(bytes, counted);
    return { err, calls, f };
  }

  it('an ordinary workbook (internal and external sheets, a sheet range, #REF) is accepted with the text Stage A models', async () => {
    const globals = [
      ...rec(0x01ae, [...le16(2), ...le16(0x0401)]),
      ...rec(0x01ae, [...le16(1), ...le16(1), 0, 0x78, ...le16(4), 0, ...ascii('Data')]),
      ...externSheet([[0, 0, 0], [0, 1, 1], [0, 0, 1], [0, -1, -1], [1, 0, 0]]),
    ];
    const rgce = [
      ...ref3d(0), ...ref3d(1, 1, 1), 0x03, ...area3d(2, 0, 1, REL, REL | 1), 0x03, ...ref3d(3, 2, REL | 2), 0x03,
      ...area3d(4, 0, 2, 0, 0xff), 0x03,
    ];
    const bytes = xls([{ name: 'Sheet1', records: formula(0, rgce) }, { name: "It's Q1", records: [] }], globals);
    expect(await formulas(bytes)).toEqual({ err: null, calls: 1, f: ["Sheet1!A1+'It''s Q1'!$B$2+'Sheet1:It''s Q1'!A1:B2+#REF!C3+Data!$1:$3"] });
  });

  it('the reproduced expansion never reaches SheetJS', async () => {
    expect(await formulas(one(formula(0, sum(40, (i) => (i % 2 ? area3d(0) : ref3d(0)))), external))).toMatchObject({ calls: 0, f: [] });
  });
});
