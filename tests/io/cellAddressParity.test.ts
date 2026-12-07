// Cell addresses as SheetJS 0.20.3 reads them. parse_ws_xml_data() splits rows and cells out of the
// raw sheetData text, reads a cell's attributes with parsexmltag() (entities not decoded; x:r, R and
// r_x all read as `r`; stops at the first '>'), places the cell at decode_cell(tag.r) and gives an
// r-less cell the column after the last raw /r="…"/ in its row. Reproduced at b34182d, each
// accepted by the gate: x:r="A40000000" beside r="A1" (40,000,000 dense rows from 1.5 KB, 1.1 s),
// r="A&#57;&#57;&#57;99" (57,575,799 rows, 1.5 s), 20,000 r-less cells whose text held r="XFD"
// (8.5 s). Every rejection here happens before SheetJS (zero calls).
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { buildZip, minimalXlsxEntries } from './zipBuilder.ts';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const pkg = (sheetData: string, ns = '') => buildZip(minimalXlsxEntries().map((e) => (e.name === 'xl/worksheets/sheet1.xml'
  ? { ...e, data: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${MAIN}" xmlns:x="urn:x"${ns}><sheetData>${sheetData}</sheetData></worksheet>` } : e)));

function spy(): SheetJsLike & { calls: number } {
  const s = { calls: 0, read: (): SheetJsWorkbook => { s.calls++; return { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } }; } };
  return s;
}
async function run(bytes: Uint8Array): Promise<{ err: unknown; calls: number }> {
  const xl = spy();
  const err = await importWorkbook('p.xlsx', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}
async function rejected(sheetData: string, ns = ''): Promise<void> {
  const { err, calls } = await run(pkg(sheetData, ns));
  expect(err, sheetData).not.toBeNull();
  expect(calls, sheetData).toBe(0);
}

describe('cell and row addresses SheetJS reads differently', () => {
  it('rejects the three reproduced placements with zero SheetJS calls', async () => {
    await rejected('<row r="1"><c r="A1" x:r="A40000000"><v>1</v></c></row>');
    await rejected('<row r="99999"><c r="A&#57;&#57;&#57;99"><v>1</v></c></row>');
    await rejected('<row r="1"><c t="inlineStr"><is><t>r="XFD"</t></is></c></row>');
  });

  it('rejects other spellings parsexmltag reads as r, and raw text it would cut or misread', async () => {
    for (const d of [
      '<row r="1"><c r="A1" R="A9"><v>1</v></c></row>',
      '<row r="1"><c r="A1" r_x="A9"><v>1</v></c></row>',
      '<row r="1" x:r="9"><c r="A1"><v>1</v></c></row>',
      '<row r="1"><c r="A1" s=">"><v>1</v></c></row>',
      '<row r="1"><c\tr="A1"><v>1</v></c></row>',
      '<row r="1"><c r = "A1"><v>1</v></c></row>',
      '<row r="1"><c r="A1"><v>1</v></c></row >',
      '<row r="1"><c r="A1" xr="B1"><v>1</v></c></row>',
    ]) await rejected(d);
    await rejected('<row r="1"><y.z:c r="A1"><v>1</v></y.z:c></row>', ` xmlns:y.z="${MAIN}"`);
  });

  it('rejects content SheetJS would read as a row, cell or formula', async () => {
    for (const d of [
      '<x:y/><row r="1"><c r="A1"><v>1</v></c></row>',
      'text<row r="1"><c r="A1"><v>1</v></c></row>',
      '<row r="1">text<c r="A1"><v>1</v></c></row>',
      '<row r="1"><c r="A1"><f>A1<x:b/></f><v>1</v></c></row>',
      '<row r="1"><c r="A1"><f>A1</f><f>B1</f><v>1</v></c></row>',
      '<row r="1"><c r="A1"><is><f>A1</f></is><v>1</v></c></row>',
      '<row r="1"><c r="A1"><fx/><v>1</v></c></row>',
      '<row r="1"><c><f t="shared" si="0" dtr="1">A1</f><v>1</v></c></row>',
    ]) await rejected(d);
  });

  it('keeps r-less cells (as some writers produce) and ordinary addressed cells', async () => {
    expect(await run(pkg('<row r="1"><c><v>1</v></c><c><v>2</v></c><c t="inlineStr"><is><t>plain</t></is></c></row><row><c><v>3</v></c></row>')))
      .toEqual({ err: null, calls: 1 });
    expect(await run(pkg('<row r="2" spans="1:3"><c r="A2" s="1" t="n"><v>1</v></c><c r="$B$2"><f t="shared" ref="B2:B3" si="0">A2*2</f><v>2</v></c></row><row r="3"><c r="B3"><f t="shared" si="0"/><v>2</v></c></row>')))
      .toEqual({ err: null, calls: 1 });
  });
});
