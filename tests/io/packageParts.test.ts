// N1 regression: SheetJS 0.20.3 selects package parts by content type and by relationship, not by
// file extension. Every part it can read as XML must be strictly XML-scanned and budgeted before
// SheetJS runs, and every rejection must happen with zero SheetJS invocations.
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike, type SheetJsWorkbook } from '../../src/io/importWorkbook.ts';
import { InvalidArchive, LimitExceeded, XLSX_PREFLIGHT_LIMITS } from '../../src/io/limits.ts';
import { sheetJsResolvePath, sourceOfRelationshipsPart } from '../../src/io/packageParts.ts';
import { buildZip, minimalXlsxEntries, validPackageXml, type EntrySpec } from './zipBuilder.ts';

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_R = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = {
  core: 'application/vnd.openxmlformats-package.core-properties+xml',
  app: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
  custom: 'application/vnd.openxmlformats-officedocument.custom-properties+xml',
  link: 'application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml',
  people: 'application/vnd.ms-excel.person+xml',
  sstLegacy: 'application/vnd.ms-excel.sharedStrings',
  addin: 'application/vnd.ms-excel.addin.macroEnabled.main+xml',
  vml: 'application/vnd.openxmlformats-officedocument.vmlDrawing',
  png: 'image/png',
  bin: 'application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings',
};

function externalLinkXml(bytes: number): string {
  const prefix = `${XML}<externalLink xmlns="${MAIN}"><extLst><ext uri="{00000000-0000-0000-0000-000000000000}"><vendor:payload xmlns:vendor="urn:exorcell:test">`;
  const suffix = '</vendor:payload></ext></extLst></externalLink>';
  return prefix + 'x'.repeat(bytes - prefix.length - suffix.length) + suffix;
}

function peopleXml(n: number): string {
  const records = Array.from({ length: n }, (_, i) => `<person displayName="Person ${i}" id="{${i}}" userId="user-${i}" providerId="Office"/>`).join('');
  return `${XML}<personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">${records}</personList>`;
}

function customProps(n: number, comment = false): string {
  let body = '';
  for (let i = 0; i < n; i++) body += `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${i + 2}" name="p${i}"><vt:lpwstr>v${i}</vt:lpwstr></property>`;
  return `${XML}${comment ? '<!-- hidden -->' : ''}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${body}</Properties>`;
}

interface Pkg { ct?: string; parts?: EntrySpec[]; sheet?: string; sheetRels?: string }
/** A minimal valid package with extra content-type entries, extra parts and an optional custom sheet1 and its rels. */
function pkg(p: Pkg = {}): Uint8Array {
  const base = validPackageXml();
  const contentTypes = base.contentTypes.replace('</Types>', `${p.ct ?? ''}</Types>`);
  let entries = minimalXlsxEntries(p.parts ?? [], { contentTypes });
  if (p.sheet) entries = entries.map((e) => (e.name === 'xl/worksheets/sheet1.xml' ? { ...e, data: p.sheet! } : e));
  if (p.sheetRels) entries.push({ name: 'xl/worksheets/_rels/sheet1.xml.rels', data: p.sheetRels });
  return buildZip(entries);
}
const override = (part: string, type: string) => `<Override PartName="${part}" ContentType="${type}"/>`;
const rels = (...r: string[]) => `${XML}<Relationships xmlns="${PKG_R}">${r.join('')}</Relationships>`;
const rel = (id: string, type: string, target: string, extra = '') => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"${extra}/>`;
const sheet = (tail = '') => `${XML}<worksheet xmlns="${MAIN}" xmlns:r="${R}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData>${tail}</worksheet>`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function spy(): SheetJsLike & { calls: number } {
  const s = {
    calls: 0,
    read: (): SheetJsWorkbook => { s.calls++; return { SheetNames: ['Sheet1'], Sheets: { Sheet1: { '!data': [[{ t: 'n', v: 1 }]] } } }; },
  };
  return s;
}

/** Imports through the full gate; returns the error (if any) and how many times SheetJS was invoked. */
async function run(bytes: Uint8Array, xl: SheetJsLike & { calls: number } = spy()): Promise<{ err: unknown; calls: number }> {
  const err = await importWorkbook('t.xlsx', bytes, xl, { trustedInAppReplica: true }).then(() => null, (e: unknown) => e);
  return { err, calls: xl.calls };
}
async function expectRejected(bytes: Uint8Array, cls: typeof InvalidArchive | typeof LimitExceeded, re?: RegExp): Promise<void> {
  const { err, calls } = await run(bytes);
  expect(err).toBeInstanceOf(cls);
  if (re) expect(String((err as Error).message) + ' ' + String((err as { detail?: string }).detail ?? '')).toMatch(re);
  expect(calls).toBe(0);
}

describe('N1: content-type-selected parts are XML-preflighted regardless of extension', () => {
  it('rejects the reproduced custom-properties Override at /docProps/custom.dat (zero SheetJS calls)', async () => {
    await expectRejected(pkg({ ct: override('/docProps/custom.dat', CT.custom), parts: [{ name: 'docProps/custom.dat', data: customProps(1000) }] }),
      InvalidArchive, /must be a \.xml part/);
  });

  it('rejects an XML comment inside a non-.xml part that carries an XML content type', async () => {
    await expectRejected(pkg({ ct: override('/docProps/custom.dat', CT.custom), parts: [{ name: 'docProps/custom.dat', data: customProps(10, true) }] }),
      InvalidArchive, /comments are not allowed/);
  });

  it('applies the 8 MiB per-part XML limit to oversized parts whose extension is not .xml (or absent)', async () => {
    const big = customProps(80_000); // ~9.8 MB of XML
    expect(big.length).toBeGreaterThan(8 * 1024 * 1024);
    for (const name of ['docProps/custom.dat', 'docProps/custom']) {
      const { err, calls } = await run(pkg({ ct: override(`/${name}`, CT.custom), parts: [{ name, data: big }] }));
      expect(err).toMatchObject({ stage: 'A', limit: 'xml-part-size' });
      expect(calls).toBe(0);
    }
  });

  it('XML-scans parts with unknown extensions by default (binary garbage in .dat is rejected)', async () => {
    await expectRejected(pkg({ parts: [{ name: 'xl/blob.dat', data: new Uint8Array([0, 1, 2, 0xff, 0xfe]) }] }), InvalidArchive);
  });

  it('rejects Default mappings that declare an opaque binary extension as XML', async () => {
    await expectRejected(pkg({ ct: '<Default Extension="png" ContentType="application/xml"/>', parts: [{ name: 'xl/media/a.png', data: PNG }] }),
      InvalidArchive, /Default \.png/);
    await expectRejected(pkg({ ct: `<Default Extension="bin" ContentType="${CT.custom}"/>`, parts: [{ name: 'docProps/custom.bin', data: customProps(5) }] }),
      InvalidArchive, /unsafe content type mapping/);
  });

  it('a Default XML mapping for a non-opaque extension is still fully scanned and budgeted', async () => {
    const ct = '<Default Extension="dat" ContentType="application/xml"/>';
    await expectRejected(pkg({ ct, parts: [{ name: 'xl/note.dat', data: `${XML}<!-- x --><a/>` }] }), InvalidArchive, /comments/);
    const { err, calls } = await run(pkg({ ct, parts: [{ name: 'xl/note.dat', data: `${XML}<a/>` }] }));
    expect(err).toBeNull();
    expect(calls).toBe(1);
  });

  it('rejects an Override that declares an opaque part with a SheetJS-parsed content type', async () => {
    await expectRejected(pkg({ ct: override('/docProps/custom.png', CT.custom), parts: [{ name: 'docProps/custom.png', data: customProps(5) }] }),
      InvalidArchive, /opaque binary part declared/);
  });

  it('rejects noncanonical PartNames for content-type-selected parts (SheetJS reads PartName verbatim)', async () => {
    const parts = [{ name: 'docProps/core.xml', data: `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>` }];
    await expectRejected(pkg({ ct: override('/docProps/./core.xml', CT.core), parts }), InvalidArchive, /noncanonical/);
    await expectRejected(pkg({ ct: override('/docProps/core%2Exml', CT.core), parts }), InvalidArchive, /noncanonical/);
  });

  it('rejects dangling and duplicate singleton Overrides (SheetJS parses only the first)', async () => {
    await expectRejected(pkg({ ct: override('/docProps/core.xml', CT.core) }), InvalidArchive, /dangling/);
    const core = `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>`;
    await expectRejected(pkg({
      ct: override('/docProps/core.xml', CT.core) + override('/docProps/core2.xml', CT.core),
      parts: [{ name: 'docProps/core.xml', data: core }, { name: 'docProps/core2.xml', data: core }],
    }), InvalidArchive, /ambiguous/);
  });

  it('counts every content type SheetJS maps to the workbook and shared-strings roles', async () => {
    const wbXml = validPackageXml().workbook;
    await expectRejected(pkg({ ct: override('/xl/alt.xml', CT.addin), parts: [{ name: 'xl/alt.xml', data: wbXml }] }), InvalidArchive, /ambiguous workbook/);
    await expectRejected(pkg({ ct: override('/xl/alt.xml', CT.sstLegacy), parts: [{ name: 'xl/alt.xml', data: `${XML}<sst xmlns="${MAIN}"/>` }] }), InvalidArchive);
  });

  it('rejects external-link Overrides that are not .xml parts', async () => {
    await expectRejected(pkg({ ct: override('/xl/externalLinks/externalLink1.dat', CT.link), parts: [{ name: 'xl/externalLinks/externalLink1.dat', data: `${XML}<externalLink xmlns="${MAIN}"/>` }] }),
      InvalidArchive, /must be a \.xml part/);
  });

  it('accepts an 8 MiB content-type-selected external-link XML part and rejects one byte over before SheetJS', async () => {
    const atLimit = externalLinkXml(XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes);
    expect(new TextEncoder().encode(atLimit).length).toBe(XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes);
    const accepted = await run(pkg({
      ct: override('/xl/externalLinks/externalLink1.xml', CT.link),
      parts: [{ name: 'xl/externalLinks/externalLink1.xml', data: atLimit }],
    }));
    expect(accepted).toEqual({ err: null, calls: 1 });
    const overLimit = externalLinkXml(XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes + 1);
    await expectRejected(pkg({
      ct: override('/xl/externalLinks/externalLink1.xml', CT.link),
      parts: [{ name: 'xl/externalLinks/externalLink1.xml', data: overLimit }],
    }), LimitExceeded, /one OOXML part size/);
  });

  it('accepts exactly 10,000 content-type-selected people records', async () => {
    const { err, calls } = await run(pkg({
      ct: override('/xl/persons/person.xml', CT.people),
      parts: [{ name: 'xl/persons/person.xml', data: peopleXml(10_000) }],
    }));
    expect(err).toBeNull();
    expect(calls).toBe(1);
  });

  it('rejects people metadata above 10,000 before SheetJS (zero calls)', async () => {
    await expectRejected(pkg({
      ct: override('/xl/persons/person.xml', CT.people),
      parts: [{ name: 'xl/persons/person.xml', data: peopleXml(10_001) }],
    }), LimitExceeded, /people records/);
  });
});

describe('N1: relationship-selected parts cannot be opaque', () => {
  it('rejects a comments relationship whose target is an opaque part', async () => {
    await expectRejected(pkg({ sheetRels: rels(rel('rId1', 'comments', '../comments1.png')), parts: [{ name: 'xl/comments1.png', data: PNG }] }),
      InvalidArchive, /relationship targets an opaque part/);
  });

  it('resolves Targets the way SheetJS does (_xHHHH_ escapes, popping past the root)', async () => {
    // SheetJS decodes _x002E_ to "." and reads xl/comments1.png; a strict resolver would see a missing part.
    await expectRejected(pkg({ sheetRels: rels(rel('rId1', 'comments', '../comments1_x002E_png')), parts: [{ name: 'xl/comments1.png', data: PNG }] }),
      InvalidArchive, /opaque part/);
    expect(sheetJsResolvePath('../../../../x.png', 'xl/worksheets/sheet1.xml')).toBe('x.png');
    expect(sourceOfRelationshipsPart('xl/worksheets/_rels/sheet1.xml.rels')).toBe('xl/worksheets/sheet1.xml');
    expect(sourceOfRelationshipsPart('_rels/.rels')).toBe('');
  });

  it('rejects a legacyDrawing r:id that selects an image-typed relationship to an opaque part', async () => {
    await expectRejected(pkg({
      sheet: sheet('<legacyDrawing r:id="rId2"/>'),
      sheetRels: rels(rel('rId2', 'image', '../media/evil.png')),
      parts: [{ name: 'xl/media/evil.png', data: PNG }],
    }), InvalidArchive, /drawing reference targets an opaque part/);
  });

  it('matches the raw-text legacyDrawing regex even inside element text, as SheetJS does', async () => {
    await expectRejected(pkg({
      sheet: sheet('<headerFooter><oddHeader>legacyDrawing r:id="rId2"</oddHeader></headerFooter>'),
      sheetRels: rels(rel('rId2', 'image', '../media/evil.png')),
      parts: [{ name: 'xl/media/evil.png', data: PNG }],
    }), InvalidArchive, /drawing reference/);
  });

  it('rejects relationship Ids that SheetJS and the scanner could read differently', async () => {
    await expectRejected(pkg({ sheetRels: rels(rel('r&amp;1', 'printerSettings', '../printerSettings/p1.bin')), parts: [{ name: 'xl/printerSettings/p1.bin', data: 'x' }] }),
      InvalidArchive, /invalid relationship/);
  });

  it('rejects a Relationship with duplicate attribute local names (prefixed Target)', async () => {
    const dup = `${XML}<Relationships xmlns="${PKG_R}" xmlns:x="urn:x"><Relationship Id="rId1" Type="${R}/comments" Target="../c.xml" x:Target="../c.png"/></Relationships>`;
    await expectRejected(pkg({ sheetRels: dup, parts: [{ name: 'xl/c.xml', data: `${XML}<comments xmlns="${MAIN}"/>` }, { name: 'xl/c.png', data: PNG }] }),
      InvalidArchive, /duplicate attribute/);
  });

  it('rejects an XML comment in a VML part reached through the legacy drawing relationship', async () => {
    await expectRejected(pkg({
      ct: '<Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/>',
      sheet: sheet('<legacyDrawing r:id="rId1"/>'),
      sheetRels: rels(rel('rId1', 'vmlDrawing', '../drawings/vmlDrawing1.vml')),
      parts: [{ name: 'xl/drawings/vmlDrawing1.vml', data: `${XML}<xml><!-- c --></xml>` }],
    }), InvalidArchive, /comments/);
  });
});

describe('N1: legitimate packages with standard metadata and media are still accepted', () => {
  it('accepts an extensionless binary part only when its declared content type is non-XML (vendor metadata)', async () => {
    const vendor = 'http://example.invalid/relationships/workbookmetadata';
    const wbRels = validPackageXml().workbookRels.replace('</Relationships>', `<Relationship Id="rId9" Type="${vendor}" Target="metadata"/></Relationships>`);
    const bin = new Uint8Array([0, 0xc5, 0x16, 0xda, 0x65, 0x88]);
    const base = validPackageXml();
    const withCt = (ct: string) => buildZip(minimalXlsxEntries([{ name: 'xl/metadata', data: bin }], { workbookRels: wbRels, contentTypes: base.contentTypes.replace('</Types>', `${ct}</Types>`) }));
    expect(await run(withCt(override('/xl/metadata', 'application/binary')))).toEqual({ err: null, calls: 1 });
    await expectRejected(withCt(''), InvalidArchive, /UTF-8|malformed/);
    await expectRejected(withCt(override('/xl/metadata', 'application/xml')), InvalidArchive, /UTF-8|malformed/);
  });

  it('accepts empty relationship Ids, sheet custom-property binaries and an unread dangling theme Override', async () => {
    const { err, calls } = await run(pkg({
      ct: override('/xl/theme/theme1.xml', 'application/vnd.openxmlformats-officedocument.theme+xml'),
      sheetRels: rels(rel('', 'customProperty', '../customProperty1.bin')),
      parts: [{ name: 'xl/customProperty1.bin', data: new Uint8Array([1, 0, 0, 0]) }],
    }));
    expect(err).toBeNull();
    expect(calls).toBe(1);
  });

  it('accepts printer settings, a background picture and core/app/custom properties', async () => {
    const xl = spy();
    const { err, calls } = await run(pkg({
      ct: '<Default Extension="png" ContentType="image/png"/><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings"/>'
        + override('/docProps/core.xml', CT.core) + override('/docProps/app.xml', CT.app) + override('/docProps/custom.xml', CT.custom),
      sheet: sheet('<pageSetup r:id="rId1"/><picture r:id="rId2"/>'),
      sheetRels: rels(rel('rId1', 'printerSettings', '../printerSettings/printerSettings1.bin'), rel('rId2', 'image', '../media/image1.png')),
      parts: [
        { name: 'xl/printerSettings/printerSettings1.bin', data: new Uint8Array([0, 0, 1, 0]) },
        { name: 'xl/media/image1.png', data: PNG },
        { name: 'docProps/core.xml', data: `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>a</dc:creator></cp:coreProperties>` },
        { name: 'docProps/app.xml', data: `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Excel</Application></Properties>` },
        { name: 'docProps/custom.xml', data: customProps(3) },
      ],
    }), xl);
    expect(err).toBeNull();
    expect(calls).toBe(1);
  });
});

let XLSX: (SheetJsLike & { write: (wb: unknown, o: unknown) => ArrayBuffer; utils: any }) | null = null;
try { XLSX = (await import('xlsx')) as never; } catch { XLSX = null; }

describe.skipIf(XLSX === null)('N1 with the real SheetJS 0.20.3', () => {
  it('a SheetJS-written workbook with core, app and custom properties imports unchanged', async () => {
    const x = XLSX!;
    const wb = x.utils.book_new();
    x.utils.book_append_sheet(wb, x.utils.aoa_to_sheet([['a', 1], ['b', 2]]), 'Data');
    wb.Props = { Title: 'T', Author: 'A' };
    wb.Custprops = { Project: 'EXORCELL', Reviewed: true };
    const bytes = new Uint8Array(x.write(wb, { type: 'array', bookType: 'xlsx' }));
    let calls = 0;
    const counted: SheetJsLike = { read: (b, o) => { calls++; return x.read(b, o); } };
    const { model } = await importWorkbook('p.xlsx', bytes, counted, { trustedInAppReplica: true });
    expect(calls).toBe(1);
    expect(model.sheet('Data')!.getCell(1, 1)).toMatchObject({ value: 2 });
  });

  it('the reproduced 300,000-property custom.dat package is rejected before the real SheetJS runs', async () => {
    const x = XLSX!;
    let calls = 0;
    const counted = { get calls() { return calls; }, read: (b: Uint8Array, o: Record<string, unknown>) => { calls++; return x.read(b, o); } };
    const { err } = await run(pkg({ ct: override('/docProps/custom.dat', CT.custom), parts: [{ name: 'docProps/custom.dat', data: customProps(300_000) }] }), counted as never);
    expect(err).toMatchObject({ stage: 'A', limit: 'xml-part-size' });
    expect(calls).toBe(0);
  });
});
