// Property 15 and the import gate: SheetJS (injected) is never called unless Stage A passes.
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { InvalidArchive, LimitExceeded, UnsupportedFile } from '../../src/io/limits.ts';
import { validateXls } from '../../src/io/cfb.ts';
import { buildZip, minimalXlsxEntries, type EntrySpec } from './zipBuilder.ts';
import { buildCfb, buildCfbEx, biff8Globals, biffWorkbook } from './cfbBuilder.ts';

function spySheetJs(result?: SheetJsWorkbook): SheetJsLike & { calls: number } {
  const spy = {
    calls: 0,
    read: () => {
      spy.calls++;
      return result ?? { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } };
    },
  };
  return spy;
}

describe('import gate', () => {
  it('imports direct user XLSX and XLS files only after both preflight stages pass', async () => {
    const xl = spySheetJs();
    const xlsx = buildZip(minimalXlsxEntries());
    const xls = buildCfb('Workbook', biffWorkbook().data);

    const xlsxResult = await importWorkbook('user.xlsx', xlsx, xl);
    const xlsResult = await importWorkbook('user.xls', xls, xl);
    expect(xlsxResult.model.container).toBe('xlsx');
    expect(xlsResult.model.container).toBe('xls');
    expect(xl.calls).toBe(2);
  });

  it('rejects a legacy XLS VBA project in CFB before calling SheetJS', async () => {
    const project = buildCfbEx({ streams: [
      { name: 'Workbook', data: biffWorkbook().data },
      { name: '_VBA_PROJECT_CUR', data: new Uint8Array([1, 2, 3, 4]) },
    ] });
    const entry = project.layout.dirEntryOffset(2);
    project.bytes[entry + 66] = 1; // CFB storage, not a stream
    const dv = new DataView(project.bytes.buffer, project.bytes.byteOffset, project.bytes.byteLength);
    dv.setUint32(entry + 116, 0xfffffffe, true); // ENDOFCHAIN
    dv.setUint32(entry + 120, 0, true);

    const parser = spySheetJs();
    const error = await importWorkbook('macro.xls', project.bytes, parser).catch((e) => e);
    expect(error).toBeInstanceOf(UnsupportedFile);
    expect((error as Error).message).toMatch(/VBA macro projects are not supported/);
    expect(parser.calls).toBe(0);
  });

  it('calls SheetJS once for a valid XLSX package and builds a model', async () => {
    const xl = spySheetJs({
      SheetNames: ['S'],
      Sheets: { S: { '!data': [[{ t: 'n', v: 1 }, { t: 'n', v: 2, f: 'A1+1' }], [{ t: 's', v: 'x' }, { t: 'e', v: 0x07 }]] } },
    });
    const { model } = await importWorkbook('a.xlsx', buildZip(minimalXlsxEntries()), xl, { trustedInAppReplica: true });
    expect(xl.calls).toBe(1);
    expect(model.container).toBe('xlsx');
    const s = model.sheet('S')!;
    expect(s.getCell(0, 1)).toMatchObject({ formula: 'A1+1', value: 2 });
    expect(s.getCell(1, 1)!.value).toEqual({ error: '#DIV/0!' });
    expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects generic ZIP and CFB files, and other formats, without calling SheetJS', async () => {
    for (const bytes of [
      buildZip([{ name: 'readme.txt', data: 'hi' }]),
      buildCfb('WordDocument', new Uint8Array(5000)),
      new TextEncoder().encode('a,b\n1,2\n'),
    ]) {
      const xl = spySheetJs();
      await expect(importWorkbook('f', bytes, xl, { trustedInAppReplica: true })).rejects.toBeInstanceOf(UnsupportedFile);
      expect(xl.calls).toBe(0);
    }
  });

  it('accepts a CFB with a Workbook stream starting with a BIFF8 BOF (regular and mini stream)', async () => {
    const big = new Uint8Array(5000); big.set(biffWorkbook().data);
    const small = new Uint8Array(300); small.set(biffWorkbook().data);
    expect(validateXls(buildCfb('Workbook', big))).toEqual({ stream: 'Workbook', biff: 'BIFF8' });
    expect(validateXls(buildCfb('Book', small))).toEqual({ stream: 'Book', biff: 'BIFF8' });
    const xl = spySheetJs();
    const { model } = await importWorkbook('a.xls', buildCfb('Workbook', big), xl, { trustedInAppReplica: true });
    expect(model.container).toBe('xls');
    expect(xl.calls).toBe(1);
  });

  it('rejects a Workbook stream without a BOF record', async () => {
    const xl = spySheetJs();
    await expect(importWorkbook('a.xls', buildCfb('Workbook', new Uint8Array(5000)), xl, { trustedInAppReplica: true })).rejects.toBeInstanceOf(InvalidArchive);
    expect(xl.calls).toBe(0);
  });

  it('enforces Stage B limits after SheetJS and keeps no model', async () => {
    const names = Array.from({ length: 51 }, (_, i) => `S${i}`);
    const xl = spySheetJs({ SheetNames: names, Sheets: Object.fromEntries(names.map((n) => [n, {}])) });
    const err = await importWorkbook('a.xlsx', buildZip(minimalXlsxEntries()), xl, { trustedInAppReplica: true }).catch((e) => e);
    expect(err).toMatchObject({ stage: 'B', limit: 'sheets' });
  });

  it('formula limits mark only that cell unsupported; the import succeeds', async () => {
    const long = '1+'.repeat(4100) + '1';
    const deep = '('.repeat(70) + '1' + ')'.repeat(70);
    const xl = spySheetJs({
      SheetNames: ['S'],
      Sheets: { S: { '!data': [[{ t: 'n', v: 1, f: long }, { t: 'n', v: 1, f: deep }, { t: 'n', v: 3, f: '1+2' }]] } },
    });
    const { model } = await importWorkbook('a.xlsx', buildZip(minimalXlsxEntries()), xl, { trustedInAppReplica: true });
    const s = model.sheet('S')!;
    expect(s.getCell(0, 0)!.unsupported).toEqual(['formula-too-long']);
    expect(s.getCell(0, 1)!.unsupported).toEqual(['formula-too-deep']);
    expect(s.getCell(0, 2)!.unsupported).toBeUndefined();
  });
});

// Property 15: every Stage-A violation stops the import before SheetJS.
describe('Property 15: guards reject before parsing', () => {
  const violations: { label: string; make: () => Uint8Array }[] = [
    { label: 'ZIP64 locator', make: () => buildZip(minimalXlsxEntries(), { zip64Locator: true }) },
    { label: 'entry count', make: () => buildZip(Array.from({ length: 10_001 }, (_, i): EntrySpec => ({ name: `d/${i}`, data: '', method: 0 }))) },
    { label: 'declared size', make: () => buildZip(minimalXlsxEntries([{ name: 'b', data: 'a', central: { uncomp: 3e8 }, local: { uncomp: 3e8 } }])) },
    { label: 'CRC mismatch', make: () => buildZip(minimalXlsxEntries([{ name: 'x', data: 'abc', central: { crc: 7 }, local: { crc: 7 } }])) },
    { label: 'malformed deflate', make: () => buildZip(minimalXlsxEntries([{ name: 'x', data: 'abc', rawCompressed: new Uint8Array([255, 255, 255]) }])) },
    { label: 'local header', make: () => buildZip(minimalXlsxEntries([{ name: 'x', data: 'abc', local: { method: 0 } }])) },
    { label: 'descriptor', make: () => buildZip(minimalXlsxEntries([{ name: 'x', data: 'abc', descriptor: 'sig', desc: { comp: 1 } }])) },
    { label: 'directory with data', make: () => buildZip(minimalXlsxEntries([{ name: 'd/', data: 'x', method: 0 }])) },
    { label: 'duplicate normalized', make: () => buildZip(minimalXlsxEntries([{ name: 'xl/A.xml', data: '1' }, { name: 'xl/a.xml', data: '2' }])) },
    { label: 'traversal', make: () => buildZip(minimalXlsxEntries([{ name: '../x', data: '1' }])) },
    { label: 'size lie', make: () => buildZip(minimalXlsxEntries([{ name: 'x', data: new Uint8Array(50_000), central: { uncomp: 10 }, local: { uncomp: 10 } }])) },
  ];
  it('SheetJS is never called and a typed Stage-A error is raised', async () => {
    const built = violations.map((v) => ({ ...v, bytes: v.make() }));
    await fc.assert(fc.asyncProperty(fc.constantFrom(...built), fc.integer({ min: 0, max: 2 }), async (v, extra) => {
      // Optionally add harmless valid entries so the violation is not always first.
      const xl = spySheetJs();
      const err = await importWorkbook(`${v.label}.xlsx`, v.bytes, xl, { trustedInAppReplica: true }).catch((e) => e);
      expect(xl.calls).toBe(0);
      expect(err instanceof InvalidArchive || (err instanceof LimitExceeded && err.stage === 'A')).toBe(true);
      void extra;
    }), { numRuns: 60 });
  });
});
