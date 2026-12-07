import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { BIFF_PREFLIGHT_LIMITS, InvalidArchive, LimitExceeded } from '../../src/io/limits.ts';
import { biffWorkbook, buildCfbEx } from './cfbBuilder.ts';

const le16 = (v: number) => [v & 255, (v >>> 8) & 255];
const rec = (id: number, body: number[]) => [id & 255, (id >>> 8) & 255, body.length & 255, (body.length >>> 8) & 255, ...body];
const ptgArray = [0x20, ...new Array(7).fill(0)];
const ptgMemArea = [0x26, ...new Array(6).fill(0)];
const serNil = [0x00, ...new Array(8).fill(0)];

function formula(row: number, token: number[], extra: number[] = [], column = 0): number[] {
  return rec(0x0006, [
    ...le16(row), ...le16(column), ...le16(15), ...new Array(8).fill(0), 0, 0, ...new Array(4).fill(0),
    ...le16(token.length), ...token, ...extra,
  ]);
}
function arrayFormulaRecord(r1: number, r2: number, c1: number, c2: number, token: number[], extra: number[]): number[] {
  return rec(0x0021, [
    ...le16(r1), ...le16(r2), c1, c2, ...new Array(6).fill(0), ...le16(token.length), ...token, ...extra,
  ]);
}
function xls(records: number[][]): Uint8Array {
  const data = biffWorkbook(0x0600, [{ name: 'Sheet1', records: records.flat() }]).data;
  return buildCfbEx({ streams: [{ name: 'Workbook', data }] }).bytes;
}
function spy(): SheetJsLike & { calls: number } {
  const s = {
    calls: 0,
    read: (): SheetJsWorkbook => {
      s.calls++;
      return { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } };
    },
  };
  return s;
}
async function run(bytes: Uint8Array, xl: SheetJsLike & { calls: number } = spy()): Promise<{ err: unknown; calls: number }> {
  const err = await importWorkbook('ptg-extra.xls', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}
async function limited(bytes: Uint8Array, limit: string, value: number, max: number): Promise<void> {
  const { err, calls } = await run(bytes);
  expect(err).toBeInstanceOf(LimitExceeded);
  expect(err).toMatchObject({ stage: 'A', limit, value, max });
  expect(calls).toBe(0);
}
async function overLimit(bytes: Uint8Array, limit: string, max: number): Promise<void> {
  const { err, calls } = await run(bytes);
  expect(err).toBeInstanceOf(LimitExceeded);
  expect(err).toMatchObject({ stage: 'A', limit, max });
  expect((err as LimitExceeded).value).toBeGreaterThan(max);
  expect(calls).toBe(0);
}

const arrayExtra = (rows: number, columns: number, value: number[] = serNil): number[] => [
  columns - 1, ...le16(rows - 1), ...Array.from({ length: rows * columns }, () => value).flat(),
];

describe('BIFF8 formula extra data is bounded before SheetJS', () => {
  it('rejects PtgExtraArray maximum dimensions before traversing or materializing any values', async () => {
    await limited(xls([formula(0, ptgArray, [0xff, 0xff, 0xff])]),
      'biff-array-constant-elements', 65_536 * 256, BIFF_PREFLIGHT_LIMITS.maxArrayConstantElements);
  });

  it('enforces the aggregate PtgExtraArray element ceiling across formula records', async () => {
    const atCeiling = Array.from({ length: 1_024 }, (_, row) => formula(row, ptgArray, arrayExtra(1, 256)));
    expect(await run(xls(atCeiling))).toEqual({ err: null, calls: 1 });
    const over = [...atCeiling, formula(1_024, ptgArray, arrayExtra(1, 256))];
    await limited(xls(over), 'biff-array-constant-elements', 1_025 * 256, BIFF_PREFLIGHT_LIMITS.maxArrayConstantElements);
  }, 60_000);

  it('accepts the scalar and XLUnicodeString SerAr forms handled by pinned SheetJS 0.20.3', async () => {
    const entries = [
      serNil,
      [0x01, ...new Array(8).fill(0)], // number
      [0x04, 1, ...new Array(7).fill(0)], // boolean
      [0x10, ...new Array(8).fill(0)], // error
      [0x25, ...new Array(8).fill(0)], // SheetJS error alias
      [0x02, 0, 0, 0], // empty string: SheetJS consumes one flag byte
      [0x02, 2, 0, 0, 65, 66], // two-byte SBCS string
      [0x02, 2, 0, 1, 65, 0, 66, 0], // two-character DBCS string
    ];
    for (const [i, entry] of entries.entries()) {
      expect(await run(xls([formula(i, ptgArray, arrayExtra(1, 1, entry))]))).toMatchObject({ err: null, calls: 1 });
    }
  });

  it('rejects truncated array headers, string payloads and unsupported SerAr types before SheetJS', async () => {
    for (const extra of [[], [0, 0], [0, 0, 0, 0x02, 2, 0, 1, 65], [0, 0, 0, 0xff]]) {
      const { err, calls } = await run(xls([formula(0, ptgArray, extra)]));
      expect(err).toBeInstanceOf(InvalidArchive);
      expect(calls).toBe(0);
    }
  });

  it('rejects PtgArray string expansion before SheetJS, independent of the element-count budget', async () => {
    const count = 15_446; // 15,446 x (braces + quoted 255-character string) = 4,000,514 characters.
    const value = [0x02, 255, 0, 0, 0x22, ...new Array(254).fill(0x78)];
    const records = Array.from({ length: count }, (_, row) => formula(row, ptgArray, arrayExtra(1, 1, value)));
    await overLimit(xls(records), 'formula-characters', 4_000_000);
  }, 60_000);

  it('bounds aggregate array-formula text before SheetJS for valid FORMULA → ARRAY record order', async () => {
    const arrays = Array.from({ length: 530 }, (_, row) => {
      const exp = [0x01, ...le16(row), ...le16(0)];
      const cell = formula(row, exp, [], 0);
      const tokens: number[] = [];
      const extras: number[] = [];
      const value = [0x02, 255, 0, 0, ...new Array(255).fill(0x78)];
      for (let i = 0; i < 30; i++) {
        tokens.push(...ptgArray);
        extras.push(...arrayExtra(1, 1, value));
        if (i > 0) tokens.push(0x08); // PtgConcat follows the second and each subsequent operand (RPN order).
      }
      const array = arrayFormulaRecord(row, row, 0, 0, tokens, extras);
      expect(array.length - 4).toBeLessThanOrEqual(8_224); // each ARRAY record stays within BIFF8's record limit
      return [cell, array];
    }).flat();
    await overLimit(xls(arrays), 'formula-characters', 4_000_000);
  }, 60_000);

  it('preflights classed PtgRef output at the formula-character ceiling', async () => {
    const ref = [0x44, 0xff, 0xff, 0xff, 0x3f]; // classed PtgRef -> $IV$65536 (9 characters)
    const expression = [...ref, ...Array.from({ length: 1_299 }, () => [...ref, 0x03]).flat()];
    const records = Array.from({ length: 308 }, (_, row) => formula(row, expression));
    await overLimit(xls(records), 'formula-characters', 4_000_000);
  }, 60_000);

  it('preflights relative PtgRefN text after SheetJS shifts it by the formula cell', async () => {
    const refN = [0x4c, 1, 0, 0, 0x80]; // row +1, absolute column A; cells near row 50,000 render $A50002
    const expression = [...refN, ...Array.from({ length: 1_299 }, () => [...refN, 0x03]).flat()];
    const records = Array.from({ length: 400 }, (_, i) => formula(50_000 + i, expression));
    await overLimit(xls(records), 'formula-characters', 4_000_000);
  }, 60_000);

  it('preflights classed PtgArea output at the formula-character ceiling', async () => {
    const area = [0x45, 0xff, 0xff, 0xff, 0xff, 0xff, 0x3f, 0xff, 0x3f];
    const expression = [...area, ...Array.from({ length: 699 }, () => [...area, 0x03]).flat()];
    const records = Array.from({ length: 286 }, (_, row) => formula(row, expression));
    await overLimit(xls(records), 'formula-characters', 4_000_000);
  }, 60_000);

  it('preflights relative PtgAreaN text after SheetJS shifts both endpoints by the formula cell', async () => {
    const areaN = [0x4d, 1, 0, 2, 0, 0, 0x80, 0, 0x80]; // rows +1:+2, absolute column A
    const expression = [...areaN, ...Array.from({ length: 699 }, () => [...areaN, 0x03]).flat()];
    const records = Array.from({ length: 360 }, (_, i) => formula(50_000 + i, expression));
    await overLimit(xls(records), 'formula-characters', 4_000_000);
  }, 60_000);

  it('bounds PtgStr literals and concatenation output before SheetJS', async () => {
    const literal = [0x17, 255, 0, 0x22, ...new Array(254).fill(0x78)];
    const expression = [...literal, ...Array.from({ length: 14 }, () => [...literal, 0x08]).flat()];
    const records = Array.from({ length: 1_034 }, (_, row) => formula(row, expression));
    await overLimit(xls(records), 'formula-characters', 4_000_000);
  }, 60_000);

  it('counts fixed and variable function names and argument separators before SheetJS', async () => {
    const fixed = [0x41, 0x0a, 0]; // classed PtgFunc
    const variable = [0x58, 0, 0x0a, 0]; // classed PtgFuncVar
    const expression = [
      ...Array.from({ length: 1_000 }, () => fixed).flat(),
      ...Array.from({ length: 1_000 }, () => variable).flat(),
    ];
    const records = Array.from({ length: 501 }, (_, row) => formula(row, expression));
    await overLimit(xls(records), 'formula-characters', 4_000_000);
  }, 60_000);

  it('counts PtgAttrSpace only when SheetJS emits the pending spacing token', async () => {
    const expression = [0x19, 0x40, 0, 255, 0x1e, 1, 0];
    const records = Array.from({ length: 15_626 }, (_, row) => formula(row, expression));
    await limited(xls(records), 'formula-characters', 4_000_256, 4_000_000);
  }, 60_000);

  it('bounds PtgExtraMem range objects and verifies their complete eight-byte payloads', async () => {
    const refs = (count: number) => [...le16(count), ...new Array(count * 8).fill(0)];
    const atCeiling = Array.from({ length: 100 }, (_, row) => formula(row, ptgMemArea, refs(1_000)));
    expect(await run(xls(atCeiling))).toEqual({ err: null, calls: 1 });
    const over = [...atCeiling, formula(100, ptgMemArea, refs(1_000))];
    await limited(xls(over), 'biff-extra-memory-ranges', 101_000, BIFF_PREFLIGHT_LIMITS.maxExtraMemoryRanges);
    const missing = await run(xls([formula(0, ptgMemArea)]));
    expect(missing.err).toBeInstanceOf(InvalidArchive);
    expect(missing.calls).toBe(0);
    const truncated = await run(xls([formula(0, ptgMemArea, [...le16(2), ...new Array(8).fill(0)])]));
    expect(truncated.err).toBeInstanceOf(InvalidArchive);
    expect(truncated.calls).toBe(0);
  }, 60_000);
});

let XLSX: SheetJsLike | null = null;
try { XLSX = (await import('xlsx')) as never; } catch { XLSX = null; }

describe.skipIf(XLSX === null)('PtgExtraArray with the real SheetJS 0.20.3', () => {
  it('matches SheetJS array-formula text for the valid FORMULA → ARRAY sequence', async () => {
    const token: number[] = [];
    const extra: number[] = [];
    const value = [0x02, 255, 0, 0, ...new Array(255).fill(0x78)];
    for (let i = 0; i < 30; i++) {
      token.push(...ptgArray);
      extra.push(...arrayExtra(1, 1, value));
      if (i > 0) token.push(0x08); // PtgConcat follows the second and each subsequent operand (RPN order).
    }
    const bytes = xls([formula(0, [0x01, ...le16(0), ...le16(0)]), arrayFormulaRecord(0, 0, 0, 0, token, extra)]);
    const wb = XLSX!.read(bytes, {
      type: 'array', dense: true, cellFormula: true, cellHTML: false, cellText: false,
      cellDates: false, cellStyles: false, cellNF: false, sheetStubs: false, bookVBA: false,
    });
    const sheet = wb.Sheets[wb.SheetNames[0]] as { '!data'?: ({ f?: string } | undefined)[][] };
    const formulaText = sheet['!data']?.[0]?.[0]?.f;
    expect(formulaText).toBeDefined();
    expect(formulaText!.length).toBe(7_799); // 30 array constants + 29 RPN concatenations, emitted by pinned SheetJS.
  });

  it('passes a bounded array-constant formula through the actual parser', async () => {
    const counted: SheetJsLike & { calls: number } = {
      calls: 0,
      read: (bytes, options) => { counted.calls++; return XLSX!.read(bytes, options); },
    };
    const { err, calls } = await run(xls([formula(0, ptgArray, arrayExtra(1, 1, [0x01, ...new Array(8).fill(0)]))]), counted);
    expect(err).toBeNull();
    expect(calls).toBe(1);
  });
});
