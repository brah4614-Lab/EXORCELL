// Formula text budget. SheetJS 0.20.3 copies an OOXML shared formula's master text (shifted) into
// every dependent cell, and the workbook model parses and keeps every formula (~85-135 bytes per
// character in Node). A 310 KB XLSX expanded to 300M formula characters (26 s, +776 MiB) and a 47 KB
// XLSX of long formulas cost +621 MiB. Stage A estimates the volume before SheetJS (zero calls on
// rejection); Stage B enforces the exact total before the model is built.
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { FILE_LIMITS, LimitExceeded } from '../../src/io/limits.ts';
import { buildZip, minimalXlsxEntries } from './zipBuilder.ts';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const sheetOf = (rows: string) => `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${MAIN}"><sheetData>${rows}</sheetData></worksheet>`;
const pkg = (rows: string) => buildZip(minimalXlsxEntries().map((e) => (e.name === 'xl/worksheets/sheet1.xml' ? { ...e, data: sheetOf(rows) } : e)));
const refs = (n: number) => Array.from({ length: n }, (_, i) => `B${(i % 60) + 1}`).join('+');
function shared(cells: number, master: string): string {
  let rows = `<row r="1"><c r="A1"><f t="shared" ref="A1:A${cells}" si="0">${master}</f><v>0</v></c></row>`;
  for (let r = 2; r <= cells; r++) rows += `<row r="${r}"><c r="A${r}"><f t="shared" si="0"/><v>0</v></c></row>`;
  return rows;
}
const ordinary = (cells: number, f: string) => Array.from({ length: cells }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><f>${f}</f><v>0</v></c></row>`).join('');

function spy(wb?: SheetJsWorkbook): SheetJsLike & { calls: number } {
  const s = { calls: 0, read: (): SheetJsWorkbook => { s.calls++; return wb ?? { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } }; } };
  return s;
}
async function run(bytes: Uint8Array, xl = spy()): Promise<{ err: unknown; calls: number }> {
  const err = await importWorkbook('f.xlsx', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}

describe('XLSX formula text, Stage A (before SheetJS)', () => {
  it('rejects shared-formula expansion beyond the budget with zero SheetJS calls', async () => {
    const { err, calls } = await run(pkg(shared(60_000, refs(625))));
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({ stage: 'A', limit: 'formula-characters', max: 4_000_000 });
    expect(calls).toBe(0);
  });

  it('rejects ordinary long formulas beyond the budget with zero SheetJS calls', async () => {
    const { err, calls } = await run(pkg(ordinary(1100, refs(1000))));
    expect(err).toMatchObject({ stage: 'A', limit: 'formula-characters' });
    expect(calls).toBe(0);
  });

  it('accepts many shared dependents of a short master and ordinary formulas within the budget', async () => {
    expect(await run(pkg(shared(60_000, 'B1+C1*2')))).toEqual({ err: null, calls: 1 });
    expect(await run(pkg(ordinary(500, refs(1000))))).toEqual({ err: null, calls: 1 });
    expect(FILE_LIMITS.maxFormulaCharacters).toBe(4_000_000);
  });
});

describe('formula text, Stage B (exact, before the model is built)', () => {
  it('rejects a SheetJS result whose formula text exceeds the budget, whatever Stage A estimated', async () => {
    const long = 'B1+'.repeat(100_000) + 'B1';
    const cells = Array.from({ length: 14 }, () => [{ t: 'n', v: 0, f: long }]);
    const xl = spy({ SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': cells } } } as unknown as SheetJsWorkbook);
    const { err, calls } = await run(pkg(ordinary(1, 'B1')), xl);
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({ stage: 'B', limit: 'formula-characters' });
    expect(calls).toBe(1);
  });
});

// SheetJS keeps every <f t="array" ref="X:Y"> range and, for every later cell, scans all of them
// (quadratic in the sheet: 45,000 array ranges + 45,000 cells, a 620 KB file, took 29.5 s).
const arrays = (n: number, plain: number) => {
  let rows = '';
  for (let r = 1; r <= n; r++) rows += `<row r="${r}"><c r="A${r}"><f t="array" ref="A${r}:A${r}">B1</f><v>0</v></c></row>`;
  for (let r = n + 1; r <= n + plain; r++) rows += `<row r="${r}"><c r="A${r}"><v>1</v></c></row>`;
  return rows;
};

describe('XLSX array-formula scan, Stage A (before SheetJS)', () => {
  it('rejects array ranges x cells beyond the budget with zero SheetJS calls', async () => {
    const { err, calls } = await run(pkg(arrays(7500, 0)));
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({ stage: 'A', limit: 'worksheet-array-formula-scan', max: 25_000_000 });
    expect(calls).toBe(0);
  });

  it('rejects a few array ranges followed by many cells with zero SheetJS calls', async () => {
    const { err, calls } = await run(pkg(arrays(300, 90_000)));
    expect(err).toMatchObject({ stage: 'A', limit: 'worksheet-array-formula-scan' });
    expect(calls).toBe(0);
  });

  it('accepts ordinary array formulas within the budget', async () => {
    expect(await run(pkg(arrays(200, 50_000)))).toEqual({ err: null, calls: 1 });
    expect(await run(pkg(arrays(4000, 0)))).toEqual({ err: null, calls: 1 });
  });
});
