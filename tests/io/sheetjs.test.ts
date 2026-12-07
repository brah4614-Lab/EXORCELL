// Tests that need the real SheetJS package. They run wherever `xlsx` is installed (CI);
// they are skipped, never faked, where it is not.
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike } from '../../src/io/importWorkbook.ts';
import { buildPHEReplica, buildRRReplica, PHE_EXTRA_RECORDS, type SheetJsWriter } from '../../src/demo/replicas.ts';
import { runDetectors } from '../../src/detectors/index.ts';
import { compareSource } from '../../src/detectors/truncation.ts';
import { parseCsv } from '../../src/io/sourceCsv.ts';
import { previewFix } from '../../src/detectors/fixPreview.ts';
import { calibrate } from '../../src/core/evaluator/calibration.ts';
import { addr } from '../../src/core/a1.ts';
import { InvalidArchive } from '../../src/io/limits.ts';
import { buildZip, minimalXlsxEntries } from './zipBuilder.ts';

let XLSX: (SheetJsLike & SheetJsWriter) | null = null;
try {
  XLSX = (await import('xlsx')) as unknown as SheetJsLike & SheetJsWriter;
} catch {
  XLSX = null;
}
const d = describe.skipIf(XLSX === null);

d('SheetJS round trip through the full Stage-A gate', () => {
  it('imports a SheetJS-written XLSX with formulas and cached values', async () => {
    const x = XLSX!;
    const ws = x.utils.aoa_to_sheet([['a', 'b'], [1, 2], [3, 4]]);
    (ws as Record<string, unknown>).C2 = { t: 'n', v: 3, f: 'A2+B2' };
    (ws as Record<string, unknown>)['!ref'] = 'A1:C3';
    const wb = x.utils.book_new();
    x.utils.book_append_sheet(wb, ws, 'Data');
    const bytes = new Uint8Array(x.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
    const originalBytes = bytes.slice();
    const { model, stage } = await importWorkbook('rt.xlsx', bytes, x, { trustedInAppReplica: true });
    expect(bytes).toEqual(originalBytes);
    expect(stage.container).toBe('xlsx');
    expect(model.sheet('Data')!.getCell(1, 2)).toMatchObject({ formula: 'A2+B2', value: 3 });
  });
});

d('SheetJS parser-differential regression (H2)', () => {
  function instrumented() {
    let calls = 0;
    const api: SheetJsLike = {
      read(data, opts) {
        calls++;
        return XLSX!.read(data, opts);
      },
    };
    return { api, calls: () => calls };
  }

  async function mustReject(entries: ReturnType<typeof minimalXlsxEntries>) {
    const parser = instrumented();
    const bytes = buildZip(entries);
    const err = await importWorkbook('hostile.xlsx', bytes, parser.api, { trustedInAppReplica: true }).then(
      () => null,
      (error) => error,
    );
    expect(err).toBeInstanceOf(InvalidArchive);
    expect(parser.calls()).toBe(0);
  }

  it('rejects a sharedStrings Override hidden in a Content_Types comment before real SheetJS', async () => {
    const entries = minimalXlsxEntries([{ name: 'xl/alt.xml', data: '<sst><si><t>decoy</t></si></sst>' }]);
    const ct = String(entries[0].data);
    entries[0].data = ct.replace('</Types>',
      '<!--<Override PartName="/xl/alt.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>--></Types>');
    await mustReject(entries);
  });

  it('rejects a workbook Override hidden in a Content_Types comment before real SheetJS', async () => {
    const entries = minimalXlsxEntries([
      { name: 'xl/wb2.xml', data: '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Hidden" sheetId="1" r:id="rId9"/></sheets></workbook>' },
      { name: 'xl/data/big.xml', data: '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>' },
    ]);
    const ct = String(entries[0].data);
    entries[0].data = ct.replace('</Types>',
      '<!--<Override PartName="/xl/wb2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>--></Types>');
    await mustReject(entries);
  });

  it('rejects worksheet structural tags in foreign namespaces before real SheetJS', async () => {
    const foreignRow = minimalXlsxEntries();
    const rowPart = foreignRow.find((entry) => entry.name === 'xl/worksheets/sheet1.xml');
    if (!rowPart) throw new Error('worksheet fixture missing');
    rowPart.data = String(rowPart.data)
      .replace('<row r="1">', '<x:row xmlns:x="urn:exorcell:foreign" r="100001">')
      .replace('</row>', '</x:row>');
    await mustReject(foreignRow);

    const foreignCell = minimalXlsxEntries();
    const cellPart = foreignCell.find((entry) => entry.name === 'xl/worksheets/sheet1.xml');
    if (!cellPart) throw new Error('worksheet fixture missing');
    cellPart.data = String(cellPart.data)
      .replace('<c r="A1">', '<x:c xmlns:x="urn:exorcell:foreign" r="A1">')
      .replace('</c>', '</x:c>');
    await mustReject(foreignCell);

    const foreignSheetData = minimalXlsxEntries();
    const dataPart = foreignSheetData.find((entry) => entry.name === 'xl/worksheets/sheet1.xml');
    if (!dataPart) throw new Error('worksheet fixture missing');
    dataPart.data = String(dataPart.data)
      .replace('<sheetData>', '<x:sheetData xmlns:x="urn:exorcell:foreign">')
      .replace('</sheetData>', '</x:sheetData>');
    await mustReject(foreignSheetData);
  });

  it('accepts prefix-qualified row and cell tags in the validated SpreadsheetML namespace', async () => {
    const mainNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const entries = minimalXlsxEntries();
    const part = entries.find((entry) => entry.name === 'xl/worksheets/sheet1.xml');
    if (!part) throw new Error('worksheet fixture missing');
    part.data = String(part.data)
      .replace('"><sheetData>', '" xmlns:x="' + mainNs + '"><sheetData>')
      .replace('<row r="1">', '<x:row r="1">')
      .replace('</row>', '</x:row>')
      .replace('<c r="A1">', '<x:c r="A1">')
      .replace('</c>', '</x:c>');
    const { model } = await importWorkbook('prefixed.xlsx', buildZip(entries), XLSX!, { trustedInAppReplica: true });
    expect(model.sheet('Sheet1')!.getCell(0, 0)).toMatchObject({ value: 1 });
  });

  it('rejects a <sheet> entry hidden inside a workbook XML comment before real SheetJS', async () => {
    const entries = minimalXlsxEntries();
    const workbook = String(entries.find((entry) => entry.name === 'xl/workbook.xml')?.data);
    const hidden = '<sheet name="Hidden" sheetId="2" r:id="rId2"/>';
    const part = entries.find((entry) => entry.name === 'xl/workbook.xml');
    if (!part) throw new Error('workbook fixture missing');
    part.data = workbook.replace('</sheets>', `<!--${hidden}--></sheets>`);
    await mustReject(entries);
  });
});

d('Reinhart–Rogoff-style replica (task 11.2)', () => {
  it('Range Ghost HIGH with suggested range rows 30–49', async () => {
    const bytes = buildRRReplica(XLSX!);
    const { model } = await importWorkbook('rr.xlsx', bytes, XLSX!, { trustedInAppReplica: true });
    const findings = runDetectors(model);
    const rg = findings.filter((f) => f.detector === 'range-ghost');
    expect(rg).toHaveLength(1);
    expect(rg[0]).toMatchObject({ confidence: 'HIGH', anchor: 'L51' });
    expect(rg[0].evidence).toMatchObject({ rangeUsed: 'L30:L44', suggestedRange: 'L30:L49', excludedCount: 5 });
    expect(rg[0].impact?.before).not.toBe(rg[0].impact?.after);
    expect(previewFix(model, rg[0]).findingResolved).toBe(true);
    const [cal] = calibrate(model, addr);
    expect(cal.rate).toBe(1);
  });
  it('is deterministic', () => {
    expect(Buffer.from(buildRRReplica(XLSX!)).equals(Buffer.from(buildRRReplica(XLSX!)))).toBe(true);
  });
});

d('PHE-style replica (task 16.2)', () => {
  it('HIGH without source; HIGH with keys but no scope; CONFIRMED with keys + scope', async () => {
    const t0 = performance.now();
    const { xls, csv } = buildPHEReplica(XLSX!);
    const genMs = performance.now() - t0;
    const t1 = performance.now();
    const { model } = await importWorkbook('phe.xls', xls, XLSX!, { trustedInAppReplica: true });
    const importMs = performance.now() - t1;
    console.log(`[measure] PHE replica generation ${genMs.toFixed(0)} ms, import ${importMs.toFixed(0)} ms (CI runner)`);
    expect(model.container).toBe('xls');
    const sheet = model.sheets()[0];
    expect(sheet.lastRow + 1).toBe(65_536);

    const limit = runDetectors(model).filter((f) => f.detector === 'truncation');
    expect(limit).toHaveLength(1);
    expect(limit[0]).toMatchObject({ confidence: 'HIGH', kind: 'limit-reached' });

    const rows = parseCsv(csv);
    const base = { sheet: sheet.name, csvRows: rows, hasHeader: true };
    const noKeys = compareSource(model, { ...base, sameScopeConfirmed: true });
    expect(noKeys.findings[0]).toMatchObject({ confidence: 'HIGH', kind: 'count-mismatch' });
    const keysNoScope = compareSource(model, { ...base, sourceKeyColumn: 0, sheetKeyColumn: 0, sameScopeConfirmed: false });
    expect(keysNoScope.findings[0].confidence).toBe('HIGH');
    const confirmed = compareSource(model, { ...base, sourceKeyColumn: 0, sheetKeyColumn: 0, sameScopeConfirmed: true });
    expect(confirmed.findings[0].confidence).toBe('CONFIRMED');
    expect(confirmed.totalMissing).toBe(PHE_EXTRA_RECORDS);
    expect(confirmed.inferredCause).toEqual(['tail-cut', 'limit-hit']);
  }, 180_000);
});
