import { describe, expect, it } from 'vitest';
import { importWorkbook, type SheetJsLike } from '../../src/io/importWorkbook.ts';
import { InvalidArchive, LimitExceeded } from '../../src/io/limits.ts';
import { buildZip, minimalXlsxEntries } from './zipBuilder.ts';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const PREFIX = '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="' + NS + '"><sheetData>';
const SUFFIX = '</sheetData></worksheet>';

function packageWithWorksheet(xml: string): Uint8Array {
  const entries = minimalXlsxEntries();
  const worksheet = entries.find((entry) => entry.name === 'xl/worksheets/sheet1.xml');
  if (!worksheet) throw new Error('worksheet fixture missing');
  worksheet.data = xml;
  return buildZip(entries);
}

function sheetJsSpy() {
  const spy = {
    calls: 0,
    read: (_bytes: Uint8Array, _options: Record<string, unknown>) => {
      spy.calls++;
      return { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } };
    },
  };
  return spy as SheetJsLike & { calls: number };
}

async function attempt(bytes: Uint8Array) {
  const sheetjs = sheetJsSpy();
  const result = await importWorkbook('fixture.xlsx', bytes, sheetjs, { trustedInAppReplica: true }).catch((e) => e);
  return { sheetjs, result };
}

describe('pre-SheetJS worksheet resource budget', () => {
  it('scans a valid worksheet before SheetJS is called', async () => {
    const { sheetjs, result } = await attempt(packageWithWorksheet(
      PREFIX + '<row r="1"><c r="A1"><v>1</v></c><c r="B1"><v>2</v></c></row>' + SUFFIX,
    ));
    expect(result).not.toBeInstanceOf(Error);
    expect(sheetjs.calls).toBe(1);
  });

  it('rejects more than 100,000 worksheet cell elements before SheetJS', async () => {
    const rows = Array.from({ length: 50_001 }, (_, index) => {
      const row = index + 1;
      return '<row r="' + row + '"><c r="A' + row + '"/><c r="B' + row + '"/></row>';
    }).join('');
    const { sheetjs, result } = await attempt(packageWithWorksheet(PREFIX + rows + SUFFIX));
    expect(result).toBeInstanceOf(LimitExceeded);
    expect(result).toMatchObject({ stage: 'A', limit: 'worksheet-cell-elements', max: 100_000 });
    expect(sheetjs.calls).toBe(0);
  });

  it('rejects a high dense-array footprint even when the cell count is small', async () => {
    const rows = Array.from({ length: 64 }, (_, index) => {
      const row = index + 1;
      return '<row r="' + row + '"><c r="XFD' + row + '"/></row>';
    }).join('');
    const { sheetjs, result } = await attempt(packageWithWorksheet(PREFIX + rows + SUFFIX));
    expect(result).toBeInstanceOf(LimitExceeded);
    expect(result).toMatchObject({ stage: 'A', limit: 'worksheet-dense-slots' });
    expect(sheetjs.calls).toBe(0);
  });

  it('rejects a row index beyond the preflight cap before SheetJS', async () => {
    const xml = PREFIX + '<row r="100001"><c r="A100001"/></row>' + SUFFIX;
    const { sheetjs, result } = await attempt(packageWithWorksheet(xml));
    expect(result).toBeInstanceOf(LimitExceeded);
    expect(result).toMatchObject({ stage: 'A', limit: 'worksheet-row-index' });
    expect(sheetjs.calls).toBe(0);
  });

  it('rejects duplicate worksheet cell coordinates before SheetJS', async () => {
    const xml = PREFIX + '<row r="1"><c r="A1"/><c r="A1"/></row>' + SUFFIX;
    const { sheetjs, result } = await attempt(packageWithWorksheet(xml));
    expect(result).toBeInstanceOf(InvalidArchive);
    expect(result).toMatchObject({ reason: 'duplicate worksheet cell reference' });
    expect(sheetjs.calls).toBe(0);
  });

  it('rejects malformed worksheet XML before SheetJS', async () => {
    const xml = PREFIX + '<row r="1"><c r="A1"/>';
    const { sheetjs, result } = await attempt(packageWithWorksheet(xml));
    expect(result).toBeInstanceOf(InvalidArchive);
    expect(sheetjs.calls).toBe(0);
  });

  it('rejects reversed worksheet dimensions before SheetJS', async () => {
    const xml = PREFIX.replace('<sheetData>', '<dimension ref="XFD1:A1"/><sheetData>') +
      '<row r="1"><c r="A1"/></row>' + SUFFIX;
    const { sheetjs, result } = await attempt(packageWithWorksheet(xml));
    expect(result).toBeInstanceOf(InvalidArchive);
    expect(result).toMatchObject({ reason: 'reversed worksheet dimension' });
    expect(sheetjs.calls).toBe(0);
  });

  it('rejects an oversized XML part from its declared size before inflation and SheetJS', async () => {
    const xml = PREFIX + '<!--' + 'x'.repeat(8 * 1024 * 1024) + '-->' + SUFFIX;
    const { sheetjs, result } = await attempt(packageWithWorksheet(xml));
    expect(result).toBeInstanceOf(LimitExceeded);
    expect(result).toMatchObject({ stage: 'A', limit: 'xml-part-size' });
    expect(sheetjs.calls).toBe(0);
  });
});
