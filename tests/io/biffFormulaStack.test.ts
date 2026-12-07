// Reject BIFF formula streams whose RPN operations pop values that do not exist.
// The preflight must stop these before the pinned SheetJS parser can stringify "undefined".
import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { InvalidArchive } from '../../src/io/limits.ts';
import { biffWorkbook, buildCfbEx } from './cfbBuilder.ts';

const le16 = (v: number) => [v & 255, (v >>> 8) & 255];
const le32 = (v: number) => [...le16(v & 0xffff), ...le16(v >>> 16)];
const rec = (id: number, body: number[]) => [...le16(id), ...le16(body.length), ...body];
const formulaRecord = (rgce: number[]) => rec(0x0006, [
  ...le16(0), ...le16(0), ...le16(15), ...new Array(8).fill(0), 0, 0, ...le32(0),
  ...le16(rgce.length), ...rgce,
]);
const xls = (rgce: number[]) => buildCfbEx({
  streams: [{ name: 'Workbook', data: biffWorkbook(0x0600, [
    { name: 'Sheet1', records: formulaRecord(rgce) },
  ], []).data }],
}).bytes;

function spy(): SheetJsLike & { calls: number } {
  const s = {
    calls: 0,
    read: (): SheetJsWorkbook => {
      s.calls++;
      return { SheetNames: [], Sheets: {} };
    },
  };
  return s;
}
async function run(rgce: number[]): Promise<{ err: unknown; calls: number }> {
  const xl = spy();
  const err = await importWorkbook('formula.xls', xls(rgce), xl, { trustedInAppReplica: true })
    .then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}
async function rejected(rgce: number[]): Promise<void> {
  const { err, calls } = await run(rgce);
  expect(err).toBeInstanceOf(InvalidArchive);
  expect((err as Error).message).toMatch(/formula RPN stack underflow/);
  expect(calls).toBe(0);
}

describe('BIFF formula RPN stack preflight', () => {
  it('rejects binary operator underflow, including PtgAdd and PtgUnion, before SheetJS', async () => {
    await rejected([0x03]); // PtgAdd, zero operands
    await rejected([0x10]); // PtgUnion, zero operands
    await rejected([0x1e, 1, 0, ...Array(8_000).fill(0x03)]); // PtgInt + repeated PtgAdd
  });

  it('rejects unary, parenthesis and PtgAttrSum underflow before SheetJS', async () => {
    await rejected([0x12]); // PtgUplus
    await rejected([0x13]); // PtgUminus
    await rejected([0x14]); // PtgPercent
    await rejected([0x15]); // PtgParen
    await rejected([0x19, 0x10, 0, 0]); // PtgAttrSum
  });

  it('rejects fixed- and variable-arity function calls with missing operands', async () => {
    await rejected([0x21, 0x02, 0x00]); // PtgFunc: function id 2 consumes one argument
    await rejected([0x22, 0x02, 0x01, 0x00]); // PtgFuncVar: argc=2
  });

  it('accepts zero-argument fixed and variable functions as one RPN value', async () => {
    // PtgFunc NOW (function id 74) and a zero-argument PtgFuncVar, each followed by + 1.
    expect(await run([0x21, 0x4a, 0x00, 0x1e, 1, 0, 0x03])).toMatchObject({ err: null, calls: 1 });
    expect(await run([0x22, 0x00, 0x4a, 0x00, 0x1e, 1, 0, 0x03])).toMatchObject({ err: null, calls: 1 });
  });

  it('accepts balanced binary and function expressions', async () => {
    expect(await run([0x1e, 1, 0, 0x1e, 2, 0, 0x03])).toMatchObject({ err: null, calls: 1 });
    expect(await run([0x1e, 1, 0, 0x21, 0x02, 0x00])).toMatchObject({ err: null, calls: 1 });
    expect(await run([0x1e, 1, 0, 0x1e, 2, 0, 0x22, 0x02, 0x01, 0x00])).toMatchObject({ err: null, calls: 1 });
  });

  it('imports a SheetJS-written zero-argument NOW() formula inside a binary expression', async () => {
    const x = XLSX as unknown as {
      read(data: Uint8Array, opts: Record<string, unknown>): SheetJsWorkbook;
      write(wb: unknown, opts: Record<string, unknown>): ArrayBuffer;
      utils: { aoa_to_sheet(data: unknown[][]): Record<string, unknown>; book_new(): unknown; book_append_sheet(wb: unknown, ws: unknown, name: string): void };
    };
    const ws = x.utils.aoa_to_sheet([[45678]]) as Record<string, { f?: string; v?: number }>;
    ws.A1.f = 'NOW()+1';
    ws.A1.v = 45678;
    const wb = x.utils.book_new();
    x.utils.book_append_sheet(wb, ws, 'Data');
    const bytes = new Uint8Array(x.write(wb, { type: 'array', bookType: 'xls' }));
    let calls = 0;
    const { model } = await importWorkbook('valid-now-formula.xls', bytes, {
      read: (data, opts) => { calls++; return x.read(data, opts); },
    }, { trustedInAppReplica: true });
    expect(calls).toBe(1);
    expect(model.sheet('Data')!.getCell(0, 0)).toMatchObject({ value: 45678 });
  });

  it('imports a SheetJS-written formula workbook as a valid compatibility control', async () => {
    const x = XLSX as unknown as {
      read(data: Uint8Array, opts: Record<string, unknown>): SheetJsWorkbook;
      write(wb: unknown, opts: Record<string, unknown>): ArrayBuffer;
      utils: { aoa_to_sheet(data: unknown[][]): Record<string, unknown>; book_new(): unknown; book_append_sheet(wb: unknown, ws: unknown, name: string): void };
    };
    const ws = x.utils.aoa_to_sheet([[3]]) as Record<string, { f?: string; v?: number }>;
    ws.A1.f = '1+2';
    ws.A1.v = 3;
    const wb = x.utils.book_new();
    x.utils.book_append_sheet(wb, ws, 'Data');
    const bytes = new Uint8Array(x.write(wb, { type: 'array', bookType: 'xls' }));
    let calls = 0;
    const { model } = await importWorkbook('valid-formula.xls', bytes, {
      read: (data, opts) => { calls++; return x.read(data, opts); },
    }, { trustedInAppReplica: true });
    expect(calls).toBe(1);
    expect(model.sheet('Data')!.getCell(0, 0)).toMatchObject({ value: 3 });
  });
});
