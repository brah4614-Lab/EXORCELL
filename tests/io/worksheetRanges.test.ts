// OOXML range metadata: SheetJS 0.20.3 creates one cell object for every cell covered by a worksheet
// hyperlink range (parse_ws_xml_hlinks) and one !merges range per mergeCell. Ranges are validated and
// budgeted before SheetJS; every rejection here proves zero SheetJS invocations.
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { InvalidArchive, XLSX_PREFLIGHT_LIMITS } from '../../src/io/limits.ts';
import { excelRangeArea } from '../../src/io/sheetBudget.ts';
import { buildZip, minimalXlsxEntries } from './zipBuilder.ts';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const sheetWith = (tail: string) => `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${MAIN}" xmlns:x="${MAIN}" xmlns:o="urn:other"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>${tail}</worksheet>`;
const pkg = (tail: string) => buildZip(minimalXlsxEntries().map((e) => (e.name === 'xl/worksheets/sheet1.xml' ? { ...e, data: sheetWith(tail) } : e)));
const links = (...refs: string[]) => `<hyperlinks>${refs.map((r) => `<hyperlink ref="${r}" location="Sheet1!A1"/>`).join('')}</hyperlinks>`;

function spy(): SheetJsLike & { calls: number } {
  const s = { calls: 0, read: (): SheetJsWorkbook => { s.calls++; return { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } }; } };
  return s;
}
async function run(bytes: Uint8Array): Promise<{ err: unknown; calls: number }> {
  const xl = spy();
  const err = await importWorkbook('r.xlsx', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}

describe('worksheet hyperlink ranges', () => {
  it('rejects the reproduced full-width and large hyperlink ranges with zero SheetJS calls', async () => {
    for (const ref of ['A1:XFD100000', 'A1:CV100000', 'A1:Z40000']) {
      const { err, calls } = await run(pkg(links(ref)));
      expect(err).toMatchObject({ stage: 'A', limit: 'worksheet-hyperlink-cells' });
      expect(calls).toBe(0);
    }
  });

  it('sums hyperlink areas across ranges and accepts the exact budget', async () => {
    expect(XLSX_PREFLIGHT_LIMITS.maxHyperlinkCells).toBe(100_000);
    expect(await run(pkg(links('A1:J5000', 'A5001:J10000')))).toEqual({ err: null, calls: 1 });
    const over = await run(pkg(links('A1:J5000', 'A5001:J10000', 'K1')));
    expect(over.err).toMatchObject({ limit: 'worksheet-hyperlink-cells', value: 100_001 });
    expect(over.calls).toBe(0);
  });

  it('counts tags and attribute spellings that SheetJS treats as a hyperlink ref', async () => {
    for (const tag of ['<o:hyperlink ref="A1:J10001"/>', '<hyperlink REF="A1:J10001"/>', '<hyperlink ref_x="A1:J10001"/>', '<hyperlink o:ref="A1:J10001"/>']) {
      const { err, calls } = await run(pkg(`<hyperlinks>${tag}</hyperlinks>`));
      expect(err).toMatchObject({ limit: 'worksheet-hyperlink-cells' });
      expect(calls).toBe(0);
    }
  });

  it('rejects malformed, reversed and out-of-grid hyperlink ranges', async () => {
    for (const ref of ['a1:b2', 'A0', '$A$1:$B$2', 'B2:A1', 'A1:A99999999', 'XFE1', 'A1:B']) {
      const { err, calls } = await run(pkg(links(ref)));
      expect(err).toBeInstanceOf(InvalidArchive);
      expect((err as Error).message).toMatch(/hyperlink range/);
      expect(calls).toBe(0);
    }
  });

  it('a tag that SheetJS cuts at an attribute containing ">" exposes no ref to it and none to the budget', async () => {
    expect(await run(pkg('<hyperlinks><hyperlink display="a>b" ref="A1:XFD100000"/></hyperlinks>'))).toEqual({ err: null, calls: 1 });
  });
});

describe('worksheet merged-cell ranges', () => {
  it('validates every mergeCell element, in any namespace', async () => {
    for (const tail of ['<mergeCells><mergeCell ref="A1:"/></mergeCells>', '<mergeCells><mergeCell ref="B2:A1"/></mergeCells>', '<mergeCells><o:mergeCell ref="A1:XFE2"/></mergeCells>', '<mergeCells><mergeCell/></mergeCells>']) {
      const { err, calls } = await run(pkg(tail));
      expect(err).toBeInstanceOf(InvalidArchive);
      expect((err as Error).message).toMatch(/merged-cell range/);
      expect(calls).toBe(0);
    }
    expect(await run(pkg('<mergeCells><mergeCell ref="A1:XFD1048576"/></mergeCells>'))).toEqual({ err: null, calls: 1 });
  });

  it('enforces the cumulative 100,000 merged-range budget', async () => {
    const merges = (n: number) => { let m = ''; for (let i = 0; i < n; i++) m += `<mergeCell ref="A${i + 2}:B${i + 2}"/>`; return `<mergeCells>${m}</mergeCells>`; };
    expect(await run(pkg(merges(100_000)))).toEqual({ err: null, calls: 1 });
    const over = await run(pkg(merges(100_001)));
    expect(over.err).toMatchObject({ stage: 'A', limit: 'worksheet-merge-ranges', max: 100_000 });
    expect(over.calls).toBe(0);
  }, 60_000);
});

describe('excelRangeArea', () => {
  it('computes areas inside the Excel grid and rejects everything else', () => {
    expect(excelRangeArea('A1')).toBe(1);
    expect(excelRangeArea('A1:XFD1048576')).toBe(16_384 * 1_048_576);
    expect(excelRangeArea('B2:C3')).toBe(4);
    expect(excelRangeArea('A1048577')).toBeNull();
    expect(excelRangeArea('C3:B2')).toBeNull();
  });
});
