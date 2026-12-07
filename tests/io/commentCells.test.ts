// Cells SheetJS creates outside <sheetData>. sheet_insert_comments (SheetJS 0.20.3) turns every
// comment and threaded-comment address into a worksheet cell, decoding the address with
// decode_cell() (all digits = row, all A-Z letters = column, no grid check); parse_vml does the same
// at every legacy-drawing Note shape's <x:Row>/<x:Column>; parse_ws_xml_hlinks does it for every
// cell of a hyperlink range. Those cells grow the dense row arrays that the
// gate then walks: one 2 KB comment at row 4,000,000,000 blocked for minutes, and 100,000 comments
// or one hyperlink range along column XFD took 37-38 s (SheetJS itself: under 0.5 s). Their
// footprint is now part of the dense-slot budget before SheetJS; every rejection has zero calls.
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { LimitExceeded, XLSX_PREFLIGHT_LIMITS } from '../../src/io/limits.ts';
import { buildZip, minimalXlsxEntries } from './zipBuilder.ts';

const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const TC = 'http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments';
const comments = (body: string) => `${XML}<comments xmlns="${MAIN}" xmlns:x="${MAIN}"><authors><author>a</author></authors><commentList>${body}</commentList></comments>`;
const comment = (ref: string, attr = 'ref') => `<comment ${attr}="${ref}" authorId="0"><text><t>n</t></text></comment>`;
const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;

function pkg(part: string, rels: string, name = 'xl/comments1.xml', sheetTail = ''): Uint8Array {
  return buildZip(minimalXlsxEntries([
    { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>` },
    { name, data: part },
  ]).map((e) => {
    if (e.name === 'xl/worksheets/sheet1.xml' && sheetTail) return { ...e, data: `${XML}<worksheet xmlns="${MAIN}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>${sheetTail}</worksheet>` };
    return e;
  }));
}
const cm = (body: string, times = 1) => pkg(comments(body), Array.from({ length: times }, (_, i) => rel(`rId${i + 1}`, `${R}/comments`, '../comments1.xml')).join(''));

function spy(): SheetJsLike & { calls: number } {
  const s = { calls: 0, read: (): SheetJsWorkbook => { s.calls++; return { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } }; } };
  return s;
}
async function run(bytes: Uint8Array): Promise<{ err: unknown; calls: number }> {
  const xl = spy();
  const err = await importWorkbook('c.xlsx', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}
const range = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join('');

describe('comment addresses (sheet_insert_comments)', () => {
  it('rejects the reproduced far-row comment with zero SheetJS calls', async () => {
    const { err, calls } = await run(cm(comment('A4000000000')));
    expect(err).toBeInstanceOf(LimitExceeded);
    expect(err).toMatchObject({ stage: 'A', limit: 'worksheet-row-index' });
    expect(calls).toBe(0);
  });

  it('decodes addresses as SheetJS does (digits and letters anywhere) and applies the grid caps', async () => {
    for (const ref of ['A1:A200000', '1A00001', 'XFE1', 'a1Z2Z3Z4']) {
      const { err, calls } = await run(cm(comment(ref)));
      expect(err, ref).toBeInstanceOf(LimitExceeded);
      expect(calls, ref).toBe(0);
    }
  });

  it('rejects wide comment rows beyond the dense-slot budget with zero SheetJS calls', async () => {
    const { err, calls } = await run(cm(range(20_000, (i) => comment(`XFD${i + 1}`))));
    expect(err).toMatchObject({ stage: 'A', limit: 'worksheet-dense-slots', max: XLSX_PREFLIGHT_LIMITS.maxDenseSlots });
    expect(calls).toBe(0);
  });

  it('adds the footprint once per comments relationship that selects the part', async () => {
    const body = range(36, (i) => comment(`XFD${i + 1}`)); // 36 + 36 x 16,384 = 589,860 slots
    expect(await run(cm(body, 1))).toEqual({ err: null, calls: 1 });
    const twice = await run(cm(body, 2));
    expect(twice.err).toMatchObject({ stage: 'A', limit: 'worksheet-dense-slots' });
    expect(twice.calls).toBe(0);
  });

  it('covers the attribute and element spellings SheetJS reads, and threaded comments', async () => {
    for (const body of [comment('A4000000', 'REF'), comment('A4000000', 'x:ref'), comment('A4000000', 'ref_x'), `<x:comment ref="A4000000" authorId="0"/>`]) {
      const { err, calls } = await run(cm(body));
      expect(err, body).toMatchObject({ limit: 'worksheet-row-index' });
      expect(calls, body).toBe(0);
    }
    const threaded = `${XML}<ThreadedComments xmlns="${TC}"><threadedComment ref="A4000000" dT="2026-01-01T00:00:00" personId="{1}" id="{2}"><text>t</text></threadedComment></ThreadedComments>`;
    const { err, calls } = await run(pkg(threaded, rel('rId1', 'http://schemas.microsoft.com/office/2017/10/relationships/threadedComment', '../threadedComments/threadedComment1.xml'), 'xl/threadedComments/threadedComment1.xml'));
    expect(err).toMatchObject({ limit: 'worksheet-row-index' });
    expect(calls).toBe(0);
  });

  it('accepts ordinary comments', async () => {
    expect(await run(cm(comment('A1') + comment('B2') + comment('$C$300')))).toEqual({ err: null, calls: 1 });
    expect(await run(cm(range(2_000, (i) => comment(`D${i + 1}`))))).toEqual({ err: null, calls: 1 });
  });
});

describe('hyperlink-covered cells in the dense-slot budget', () => {
  const links = (...refs: string[]) => `<hyperlinks>${refs.map((r) => `<hyperlink ref="${r}" location="Sheet1!A1"/>`).join('')}</hyperlinks>`;
  const sheet = (tail: string) => pkg(comments(''), '', 'xl/comments1.xml', tail);

  it('rejects a hyperlink range along a far column, or at the last row, with zero SheetJS calls', async () => {
    for (const ref of ['XFD1:XFD20000', 'XFD1:XFD100000', 'A1048576']) {
      const { err, calls } = await run(sheet(links(ref)));
      expect(err, ref).toMatchObject({ stage: 'A', limit: 'worksheet-dense-slots' });
      expect(calls, ref).toBe(0);
    }
  });

  it('accepts ordinary hyperlinks, including the covered-cell budget in a narrow block', async () => {
    expect(await run(sheet(links('B2:D40', 'A1')))).toEqual({ err: null, calls: 1 });
    expect(await run(sheet(links('A1:J5000', 'A5001:J10000')))).toEqual({ err: null, calls: 1 });
  });
});

describe('legacy-drawing (VML) note anchors (parse_vml)', () => {
  const VR = `${R}/vmlDrawing`;
  const shape = (r: string, c: string) => `<v:shape type="#_x0000_t202"><x:ClientData ObjectType="Note"><x:Row>${r}</x:Row><x:Column>${c}</x:Column></x:ClientData></v:shape>`;
  const vml = (shapes: string) => `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:x="urn:schemas-microsoft-com:office:excel">${shapes}</xml>`;
  const drawing = (shapes: string, times = 1) => buildZip(minimalXlsxEntries([
    { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Array.from({ length: times }, (_, i) => rel(`rId${i + 1}`, VR, '../drawings/vmlDrawing1.vml')).join('')}</Relationships>` },
    { name: 'xl/drawings/vmlDrawing1.vml', data: vml(shapes) },
  ]).map((e) => e.name === 'xl/worksheets/sheet1.xml'
    ? { ...e, data: `${XML}<worksheet xmlns="${MAIN}" xmlns:r="${R}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><legacyDrawing r:id="rId1"/></worksheet>` }
    : e.name === '[Content_Types].xml' ? { ...e, data: e.data.replace('</Types>', '<Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/></Types>') } : e));

  it('rejects a far-row note anchor (measured: row 40,000,000 took 1.3 s) with zero SheetJS calls', async () => {
    for (const r of ['3999999999', '39999999', '100000']) {
      const { err, calls } = await run(drawing(shape(r, '0')));
      expect(err, r).toMatchObject({ stage: 'A', limit: 'worksheet-row-index' });
      expect(calls, r).toBe(0);
    }
    const col = await run(drawing(shape('0', '16384')));
    expect(col.err).toMatchObject({ limit: 'worksheet-column-index' });
    expect(col.calls).toBe(0);
  });

  it('rejects wide note anchors beyond the dense-slot budget, also when counted per relationship', async () => {
    const wide = await run(drawing(Array.from({ length: 100 }, (_, i) => shape(String(i), '16383')).join('')));
    expect(wide.err).toMatchObject({ stage: 'A', limit: 'worksheet-dense-slots' });
    expect(wide.calls).toBe(0);
    const body = Array.from({ length: 40 }, (_, i) => shape(String(i), '16383')).join(''); // 40 + 40 x 16,384
    expect(await run(drawing(body, 1))).toEqual({ err: null, calls: 1 });
    const twice = await run(drawing(body, 2));
    expect(twice.err).toMatchObject({ limit: 'worksheet-dense-slots' });
    expect(twice.calls).toBe(0);
  });

  it('accepts ordinary note anchors and ignores anchors SheetJS does not use', async () => {
    expect(await run(drawing(shape('0', '0') + shape('12', '3') + shape(' 7 ', '2')))).toEqual({ err: null, calls: 1 });
    expect(await run(drawing(shape('-1', '0') + shape('x', '1')))).toEqual({ err: null, calls: 1 });
  });
});
