// Shared-formula dependents are longer than their master. SheetJS 0.20.3 shift_formula_xlsx()
// rewrites every relative A1 reference of the master for each dependent (A1 -> A99001), so the
// earlier Stage A estimate (dependents x longest master) could be exceeded: a 510 KB workbook was
// estimated at 3,762,038 characters, accepted, and SheetJS produced 8,765,712 (Stage B rejected it
// after the parse). Stage A now charges each dependent the exact shifted length of the master
// SheetJS will use; every rejection below happens with zero SheetJS calls.
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { LimitExceeded } from '../../src/io/limits.ts';
import { buildZip, minimalXlsxEntries } from './zipBuilder.ts';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const pkg = (rows: string) => buildZip(minimalXlsxEntries().map((e) => (e.name === 'xl/worksheets/sheet1.xml'
  ? { ...e, data: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${MAIN}"><sheetData>${rows}</sheetData></worksheet>` } : e)));

/** One master `A1+A1+...` (13 references, 38 characters) in A1 and `deps` dependents below it. */
function column(deps: number): string {
  const master = Array.from({ length: 13 }, () => 'A1').join('+');
  let rows = `<row r="1"><c r="A1"><f t="shared" ref="A1:A${deps + 1}" si="0">${master}</f><v>0</v></c></row>`;
  for (let r = 2; r <= deps + 1; r++) rows += `<row r="${r}"><c r="A${r}"><f t="shared" si="0"/><v>0</v></c></row>`;
  return rows;
}

function spy(): SheetJsLike & { calls: number } {
  const s = { calls: 0, read: (): SheetJsWorkbook => { s.calls++; return { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } }; } };
  return s;
}
async function run(bytes: Uint8Array, xl: SheetJsLike & { calls: number } = spy()): Promise<{ err: unknown; calls: number }> {
  const err = await importWorkbook('s.xlsx', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}

describe('shared-formula shifting, Stage A (before SheetJS)', () => {
  it('rejects the reproduced workbook (old estimate 3,762,038; SheetJS 8,765,712) with zero SheetJS calls', async () => {
    const { err, calls } = await run(pkg(column(99_000)));
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({ stage: 'A', limit: 'formula-characters', value: 4_000_032, max: 4_000_000 });
    expect(calls).toBe(0);
  });

  it('charges exactly what SheetJS produces: 46,047 dependents (3,999,942) pass, 46,048 (4,000,032) do not', async () => {
    expect(await run(pkg(column(46_047)))).toEqual({ err: null, calls: 1 });
    const over = await run(pkg(column(46_048)));
    expect(over.err).toMatchObject({ stage: 'A', limit: 'formula-characters', value: 4_000_032 });
    expect(over.calls).toBe(0);
  });

  it('charges far-column, negative-row and repeated-key dependents conservatively', async () => {
    // Dependents above the master (rows become negative: A1 -> I-39998) and to its right; within the
    // cell, row and dense-slot budgets, so only the formula budget can reject it.
    let rows = `<row r="40000"><c r="B40000"><f t="shared" si="0">${Array.from({ length: 30 }, () => 'A1').join('+')}</f><v>0</v></c></row>`;
    for (let r = 1; r < 40_000; r++) rows += `<row r="${r}"><c r="J${r}"><f t="shared" si="0"/><v>0</v></c></row>`; // 40,000 x 10 dense slots
    const shifted = await run(pkg(rows));
    expect(shifted.err).toMatchObject({ stage: 'A', limit: 'formula-characters' });
    expect(shifted.calls).toBe(0);
    // Two masters under one key: the later one is charged as a sound aggregate of both.
    let twice = `<row r="1"><c r="A1"><f t="shared" si="0">${Array.from({ length: 40 }, () => 'A1').join('+')}</f><v>0</v></c>`
      + `<c r="B1"><f t="shared" si="0">1</f><v>0</v></c></row>`;
    for (let r = 2; r <= 40_000; r++) twice += `<row r="${r}"><c r="B${r}"><f t="shared" si="0"/><v>0</v></c></row>`;
    const merged = await run(pkg(twice));
    expect(merged.err).toMatchObject({ stage: 'A', limit: 'formula-characters' });
    expect(merged.calls).toBe(0);
  });

  it('keeps legitimate shared formulas, including different shapes side by side', async () => {
    // A long lookup group and many short arithmetic groups (an aggregate of maxima would have
    // charged every short dependent at the lookup's length and rejected this sheet).
    let rows = `<row r="1"><c r="A1"><v>1</v></c><c r="D1"><f t="shared" ref="D1:D60000" si="0">B1*C1</f><v>0</v></c>`
      + `<c r="E1"><f t="shared" ref="E1:E20000" si="1">IFERROR(VLOOKUP(A1,Sheet2!$A$1:$C$500,2,FALSE),"")</f><v>0</v></c></row>`;
    for (let r = 2; r <= 60_000; r++) {
      rows += `<row r="${r}"><c r="D${r}"><f t="shared" si="0"/><v>0</v></c>${r <= 20_000 ? `<c r="E${r}"><f t="shared" si="1"/><v>0</v></c>` : ''}</row>`;
    }
    expect(await run(pkg(rows))).toEqual({ err: null, calls: 1 });
    // Absolute references never grow; a dependent before any master receives nothing.
    let abs = `<row r="1"><c r="A1"><f t="shared" si="7"/><v>0</v></c></row><row r="2"><c r="A2"><f t="shared" si="7">$A$1*$B$1</f><v>0</v></c></row>`;
    for (let r = 3; r <= 50_000; r++) abs += `<row r="${r}"><c r="A${r}"><f t="shared" si="7"/><v>0</v></c></row>`;
    expect(await run(pkg(abs))).toEqual({ err: null, calls: 1 });
  });

  it('requires the shared-formula index SheetJS reads to be the one Stage A reads', async () => {
    const one = (f: string) => pkg(`<row r="1"><c r="A1">${f}<v>0</v></c></row>`);
    for (const f of ['<f t="shared" si="00">A1</f>', '<f t="shared" si="1e3">A1</f>', '<f t="shared" si="0" x:si="9" xmlns:x="urn:x">A1</f>',
      '<f t="shared" SI="0">A1</f>', '<f t="shared" si_x="0">A1</f>', '<f t="shared" si="&#48;">A1</f>', '<f t="shared" si="0">A1&amp;" si=""9"""</f>']) {
      const { err, calls } = await run(one(f));
      expect(err, f).not.toBeNull();
      expect(calls, f).toBe(0);
    }
  });
});

let XLSX: SheetJsLike | null = null;
try { XLSX = (await import('xlsx')) as never; } catch { XLSX = null; }

describe.skipIf(XLSX === null)('shared-formula shifting with the real SheetJS 0.20.3', () => {
  it('at the exact boundary the parser produces 3,999,942 characters and the workbook is accepted', async () => {
    let total = 0;
    const counted: SheetJsLike & { calls: number } = {
      calls: 0,
      read: (b, o) => {
        counted.calls++;
        const wb = XLSX!.read(b, o);
        for (const row of (wb.Sheets.Sheet1 as { '!data': ({ f?: string } | undefined)[][] })['!data']) for (const c of row ?? []) total += c?.f?.length ?? 0;
        return wb;
      },
    };
    const { err, calls } = await run(pkg(column(46_047)), counted);
    expect(err).toBeNull();
    expect(calls).toBe(1);
    expect(total).toBe(3_999_942);
  });
});
