// K5: semantic OOXML validation (namespace-aware). Every rejection must happen before SheetJS.
import { describe, it, expect } from 'vitest';
import { importWorkbook, type SheetJsLike } from '../../src/io/importWorkbook.ts';
import { InvalidArchive, LimitExceeded, UnsupportedFile } from '../../src/io/limits.ts';
import { resolveInternalTarget } from '../../src/io/ooxml.ts';
import { parseXml, XML_LIMITS } from '../../src/io/xml.ts';
import { buildZip, minimalXlsxEntries, validPackageXml, type EntrySpec, type PackageXml } from './zipBuilder.ts';

function spy(): SheetJsLike & { calls: number } {
  const s = {
    calls: 0,
    read: () => { s.calls++; return { SheetNames: ['S'], Sheets: { S: { '!data': [[{ t: 'n', v: 1 }]] } } }; },
  };
  return s;
}

/** Imports through the full gate; returns the error (or null) and the SheetJS call count. */
async function run(entries: EntrySpec[]): Promise<{ err: unknown; calls: number }> {
  const xl = spy();
  const err = await importWorkbook('f.xlsx', buildZip(entries), xl, { trustedInAppReplica: true }).then(() => null, (e) => e);
  return { err, calls: xl.calls };
}
async function rejected(entries: EntrySpec[], re: RegExp, cls: typeof InvalidArchive | typeof UnsupportedFile | typeof LimitExceeded = InvalidArchive) {
  const { err, calls } = await run(entries);
  expect(err, 'expected a rejection').toBeInstanceOf(cls);
  expect((err as Error).message).toMatch(re);
  expect(calls, 'SheetJS must not be called').toBe(0);
}
const pkg = (xml: Partial<PackageXml>, extra: EntrySpec[] = [], variant: 'transitional' | 'strict' = 'transitional') =>
  minimalXlsxEntries(extra, xml, variant);
const v = validPackageXml();
const T = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const S = 'http://purl.oclc.org/ooxml/officeDocument/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

describe('OOXML: valid packages', () => {
  it('accepts Transitional and Strict packages and calls SheetJS exactly once', async () => {
    for (const variant of ['transitional', 'strict'] as const) {
      const r = await run(minimalXlsxEntries([], {}, variant));
      expect(r.err, variant).toBeNull();
      expect(r.calls).toBe(1);
    }
  });
  it('accepts an unrelated external hyperlink relationship in the workbook rels', async () => {
    const rels = v.workbookRels.replace('</Relationships>', `<Relationship Id="rId9" Type="${T}/hyperlink" Target="https://example.com/" TargetMode="External"/></Relationships>`);
    expect((await run(pkg({ workbookRels: rels }))).err).toBeNull();
  });
  it('accepts absolute internal targets, dot segments and a chartsheet', async () => {
    const root = v.rootRels.replace('Target="xl/workbook.xml"', 'Target="/xl/./workbook.xml"');
    const rels = v.workbookRels.replace('Target="worksheets/sheet1.xml"', 'Target="/xl/worksheets/../worksheets/sheet1.xml"');
    expect((await run(pkg({ rootRels: root, workbookRels: rels }))).err).toBeNull();
    const wb = v.workbook.replace('</sheets>', '<sheet name="C" sheetId="2" r:id="rId2"/></sheets>');
    const wr = v.workbookRels.replace('</Relationships>', `<Relationship Id="rId2" Type="${T}/chartsheet" Target="chartsheets/sheet2.xml"/></Relationships>`);
    const ct = v.contentTypes.replace('</Types>', '<Override PartName="/xl/chartsheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml"/></Types>');
    expect((await run(pkg({ workbook: wb, workbookRels: wr, contentTypes: ct }, [{ name: 'xl/chartsheets/sheet2.xml', data: '<chartsheet/>' }]))).err).toBeNull();
  });
});

describe('OOXML: package-root relationships', () => {
  it('missing _rels/.rels is not a workbook', async () => {
    await rejected(minimalXlsxEntries().filter((e) => e.name !== '_rels/.rels'), /missing _rels\/\.rels/, UnsupportedFile);
  });
  it('malformed .rels XML', async () => {
    await rejected(pkg({ rootRels: '<Relationships xmlns="x"><Relationship' }), /malformed XML part/);
    await rejected(pkg({ rootRels: '' }), /malformed XML part/);
  });
  it('wrong root element or namespace', async () => {
    await rejected(pkg({ rootRels: '<Relationships/>' }), /invalid relationships part/);
    await rejected(pkg({ rootRels: `<Rels xmlns="${REL}"/>` }), /invalid relationships part/);
  });
  it('no OfficeDocument relationship', async () => {
    await rejected(pkg({ rootRels: `<Relationships xmlns="${REL}"/>` }), /no OfficeDocument/);
    await rejected(pkg({ rootRels: v.rootRels.replace('/officeDocument"', '/thumbnail"') }), /no OfficeDocument/);
  });
  it('multiple OfficeDocument relationships', async () => {
    const two = v.rootRels.replace('</Relationships>', `<Relationship Id="rId2" Type="${T}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
    await rejected(pkg({ rootRels: two }), /multiple OfficeDocument/);
  });
  it('duplicate relationship IDs', async () => {
    const dup = v.rootRels.replace('</Relationships>', `<Relationship Id="rId1" Type="${T}/thumbnail" Target="xl/workbook.xml"/></Relationships>`);
    await rejected(pkg({ rootRels: dup }), /duplicate relationship ID/);
  });
  it('OfficeDocument target: external, dangling, wrong location', async () => {
    await rejected(pkg({ rootRels: v.rootRels.replace('Target="xl/workbook.xml"', 'Target="https://evil.example/w.xml" TargetMode="External"') }), /external relationship target/);
    await rejected(pkg({ rootRels: v.rootRels.replace('xl/workbook.xml', 'xl/missing.xml') }), /dangling relationship/);
    await rejected(pkg({ rootRels: v.rootRels.replace('xl/workbook.xml', 'xl/other.xml') }, [{ name: 'xl/other.xml', data: '<workbook/>' }]), /unsupported workbook location/);
  });
  it('invalid TargetMode and missing attributes', async () => {
    await rejected(pkg({ rootRels: v.rootRels.replace('Target="xl', 'TargetMode="internal" Target="xl') }), /invalid relationship/);
    await rejected(pkg({ rootRels: v.rootRels.replace(' Id="rId1"', '') }), /invalid relationship/);
    await rejected(pkg({ rootRels: v.rootRels.replace(/ Target="[^"]*"/, '') }), /invalid relationship/);
  });
  it('workbook content type must be a workbook main type', async () => {
    const ct = v.contentTypes.replace('spreadsheetml.sheet.main+xml', 'spreadsheetml.worksheet+xml');
    await rejected(pkg({ contentTypes: ct }), /workbook content type mismatch/);
  });
  it('rejects macro-enabled and binary macro-enabled workbook content types before SheetJS', async () => {
    for (const contentType of [
      'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
      'application/vnd.ms-excel.sheet.binary.macroEnabled.main',
      'application/vnd.ms-excel.addin.macroEnabled.main+xml',
    ]) {
      const ct = v.contentTypes.replace(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
        contentType,
      );
      await rejected(pkg({ contentTypes: ct }), /Macro-enabled Excel workbooks and add-ins are not supported/, UnsupportedFile);
    }
  });
  it('rejects a VBA project part even when the file is otherwise declared as a normal XLSX', async () => {
    await rejected(pkg({}, [{ name: 'xl/vbaProject.bin', data: new Uint8Array([0, 1, 2, 3]) }]), /VBA macro projects are not supported/, UnsupportedFile);
  });
});

describe('OOXML: traversal and unsafe references', () => {
  const targets = ['../evil.xml', '/../evil.xml', 'xl/../../evil.xml', 'xl\\workbook.xml', '%2e%2e/evil.xml', 'xl%2Fworkbook.xml', 'xl/%5cworkbook.xml',
    'file:///etc/passwd', 'http://evil.example/x', '//host/share/x', 'xl/workbook.xml#frag', 'xl/workbook.xml?x=1', 'xl//workbook.xml', '', 'xl/%zz', ];
  it.each(targets)('rejects internal target %j in _rels/.rels', async (t) => {
    await rejected(pkg({ rootRels: v.rootRels.replace('Target="xl/workbook.xml"', `Target="${t}"`) }), /unsafe relationship target/);
  });
  it('a NUL byte in a target is malformed XML', async () => {
    await rejected(pkg({ rootRels: v.rootRels.replace('Target="xl/workbook.xml"', 'Target="xl/work\u0000book.xml"') }), /malformed XML part/);
  });
  // The workbook rels are relative to xl/, so '../x' still lands inside the package (then dangles).
  const wbTargets = targets.map((t) => (t === '../evil.xml' ? '../../evil.xml' : t === 'xl/../../evil.xml' ? '../../../evil.xml' : t));
  it.each(wbTargets)('rejects worksheet target %j in the workbook rels', async (t) => {
    await rejected(pkg({ workbookRels: v.workbookRels.replace('Target="worksheets/sheet1.xml"', `Target="${t}"`) }), /unsafe relationship target/);
  });
  it('resolveInternalTarget resolves relative to the source directory and stays inside the package', () => {
    expect(resolveInternalTarget('xl', 'worksheets/sheet1.xml', 't')).toBe('xl/worksheets/sheet1.xml');
    expect(resolveInternalTarget('xl', '../docProps/app.xml', 't')).toBe('docProps/app.xml');
    expect(resolveInternalTarget('xl', '/a/b.xml', 't')).toBe('a/b.xml');
    expect(resolveInternalTarget('', 'a%20b.xml', 't')).toBe('a b.xml');
    expect(() => resolveInternalTarget('xl', '../../a.xml', 't')).toThrow(InvalidArchive);
    expect(() => resolveInternalTarget('', '/', 't')).toThrow(InvalidArchive);
  });
  it('rejects nested relationship records before SheetJS', async () => {
    const nested = v.workbookRels.replace('</Relationships>',
      `<Relationship Id="rId9" Type="${T}/thumbnail" Target="thumbnail.xml"><Relationship Id="rId10" Type="${T}/worksheet" Target="worksheets/hidden.xml"/></Relationship></Relationships>`);
    await rejected(pkg({ workbookRels: nested }, [
      { name: 'xl/thumbnail.xml', data: '<thumbnail/>' },
      { name: 'xl/worksheets/hidden.xml', data: '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>' },
    ]), /Relationship elements must be empty/);
  });

  it('rejects a dangling internal relationship of any type in the manifest rels', async () => {
    const rels = v.workbookRels.replace('</Relationships>', `<Relationship Id="rId5" Type="${T}/styles" Target="styles.xml"/></Relationships>`);
    await rejected(pkg({ workbookRels: rels }), /dangling relationship/);
  });
});

describe('OOXML: workbook sheets and relationships', () => {
  it('sheet r:id missing or unresolved', async () => {
    await rejected(pkg({ workbook: v.workbook.replace(' r:id="rId1"', '') }), /invalid sheet entry/);
    await rejected(pkg({ workbook: v.workbook.replace('r:id="rId1"', 'r:id="rId77"') }), /unresolved sheet relationship/);
  });
  it('an unprefixed id attribute is not an r:id', async () => {
    await rejected(pkg({ workbook: v.workbook.replace('r:id="rId1"', 'id="rId1"') }), /invalid sheet entry/);
  });
  it('duplicate relationship IDs in the workbook rels', async () => {
    const dup = v.workbookRels.replace('</Relationships>', `<Relationship Id="rId1" Type="${T}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
    await rejected(pkg({ workbookRels: dup }), /duplicate relationship ID/);
  });
  it('duplicate sheet r:id, name and sheetId', async () => {
    await rejected(pkg({ workbook: v.workbook.replace('</sheets>', '<sheet name="B" sheetId="2" r:id="rId1"/></sheets>') }), /duplicate sheet relationship ID/);
    const rels = v.workbookRels.replace('</Relationships>', `<Relationship Id="rId2" Type="${T}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`);
    const ct = v.contentTypes.replace('</Types>', '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
    const extra = [{ name: 'xl/worksheets/sheet2.xml', data: '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>' }];
    await rejected(pkg({ workbookRels: rels, contentTypes: ct, workbook: v.workbook.replace('</sheets>', '<sheet name="sheet1" sheetId="2" r:id="rId2"/></sheets>') }, extra), /duplicate sheet name/);
    await rejected(pkg({ workbookRels: rels, contentTypes: ct, workbook: v.workbook.replace('</sheets>', '<sheet name="B" sheetId="1" r:id="rId2"/></sheets>') }, extra), /duplicate sheetId/);
  });
  it('sheetId follows xsd:unsignedInt: boundaries and numeric (not lexical) uniqueness', async () => {
    const rels = v.workbookRels.replace('</Relationships>', `<Relationship Id="rId2" Type="${T}/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`);
    const ct = v.contentTypes.replace('</Types>', '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
    const extra = [{ name: 'xl/worksheets/sheet2.xml', data: '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>' }];
    const second = (id: string, first = '1') => pkg({
      workbookRels: rels, contentTypes: ct,
      workbook: v.workbook.replace('sheetId="1"', `sheetId="${first}"`).replace('</sheets>', `<sheet name="B" sheetId="${id}" r:id="rId2"/></sheets>`),
    }, extra);
    for (const ok of ['0', '4294967295', '00004294967295', '+7']) expect((await run(second(ok))).err, ok).toBeNull();
    for (const bad of ['4294967296', '99999999999', '-1', '', '1.0', '1e3', 'abc', '00000000004294967296']) {
      await rejected(second(bad), /invalid sheet entry/);
    }
    await rejected(second('0001'), /duplicate sheetId/);
    await rejected(second('+1'), /duplicate sheetId/);
    await rejected(second('4294967295', '04294967295'), /duplicate sheetId/);
    await rejected(second('0', '-0'), /duplicate sheetId/);
  });
  it('two sheets cannot share a worksheet part', async () => {
    const rels = v.workbookRels.replace('</Relationships>', `<Relationship Id="rId2" Type="${T}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
    await rejected(pkg({ workbookRels: rels, workbook: v.workbook.replace('</sheets>', '<sheet name="B" sheetId="2" r:id="rId2"/></sheets>') }), /duplicate sheet part/);
  });
  it('rejects foreign and misplaced workbook sheet tokens before SheetJS', async () => {
    const foreignSheet = v.workbook.replace('</sheets>',
      '<x:sheet xmlns:x="urn:exorcell:foreign" name="Hidden" sheetId="2" r:id="rId1"/></sheets>');
    await rejected(pkg({ workbook: foreignSheet }), /foreign or misplaced <sheet>/);

    const foreignSheets = v.workbook.replace('</workbook>',
      '<x:sheets xmlns:x="urn:exorcell:foreign"><x:sheet name="Hidden" sheetId="2" r:id="rId1"/></x:sheets></workbook>');
    await rejected(pkg({ workbook: foreignSheets }), /noncanonical <sheets>/);

    const nestedForeign = v.workbook.replace('</workbook>',
      '<extLst><x:ext xmlns:x="urn:exorcell:foreign"><x:sheets><x:sheet name="Hidden" sheetId="2" r:id="rId1"/></x:sheets></x:ext></extLst></workbook>');
    await rejected(pkg({ workbook: nestedForeign }), /noncanonical <sheets>/);

    const nestedSheet = v.workbook.replace('</workbook>',
      '<extLst><sheets><sheet name="Hidden" sheetId="2" r:id="rId1"/></sheets></extLst></workbook>');
    await rejected(pkg({ workbook: nestedSheet }), /noncanonical <sheets>/);
  });

  it('no <sheets> or no <sheet> entries; wrong root', async () => {
    await rejected(pkg({ workbook: v.workbook.replace(/<sheets>.*<\/sheets>/, '') }), /exactly one <sheets>/);
    await rejected(pkg({ workbook: v.workbook.replace(/<sheet name.*\/><\/sheets>/, '</sheets>') }), /no <sheet> entries/);
    await rejected(pkg({ workbook: '<workbook/>' }), /invalid workbook part/);
  });
  it('sheet relationship type mismatch', async () => {
    await rejected(pkg({ workbookRels: v.workbookRels.replace('/worksheet"', '/styles"') }), /sheet relationship type mismatch/);
  });
  it('external structural targets are rejected, hyperlinks are not structural', async () => {
    await rejected(pkg({ workbookRels: v.workbookRels.replace('Target="worksheets/sheet1.xml"', 'Target="https://evil.example/s.xml" TargetMode="External"') }), /external relationship target/);
    const ext = v.workbookRels.replace('</Relationships>', `<Relationship Id="rId8" Type="${T}/externalLink" Target="file:///c:/x.xlsx" TargetMode="External"/></Relationships>`);
    await rejected(pkg({ workbookRels: ext }), /external relationship target/);
  });
  it('dangling worksheet target', async () => {
    await rejected(pkg({ workbookRels: v.workbookRels.replace('sheet1.xml', 'nope.xml') }), /dangling relationship/);
  });
  it('worksheet content type missing or wrong', async () => {
    await rejected(pkg({ contentTypes: v.contentTypes.replace(/<Override PartName="\/xl\/worksheets[^>]*>/, '') }), /sheet content type mismatch/);
    await rejected(pkg({ contentTypes: v.contentTypes.replace('spreadsheetml.worksheet+xml', 'spreadsheetml.chartsheet+xml') }), /sheet content type mismatch/);
  });
  it('more than 50 sheets is a Stage-A sheets limit', async () => {
    const ids = Array.from({ length: 51 }, (_, i) => i);
    const wb = v.workbook.replace(/<sheets>.*<\/sheets>/, `<sheets>${ids.map((i) => `<sheet name="S${i}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>`);
    const { err, calls } = await run(pkg({ workbook: wb }));
    expect(err).toMatchObject({ limit: 'sheets', stage: 'A' });
    expect(calls).toBe(0);
  });
});

describe('OOXML: Transitional vs Strict namespaces', () => {
  it('Strict package with a Transitional workbook namespace is contradictory', async () => {
    const wb = validPackageXml('strict').workbook.replace('http://purl.oclc.org/ooxml/spreadsheetml/main', 'http://schemas.openxmlformats.org/spreadsheetml/2006/main');
    await rejected(minimalXlsxEntries([], { workbook: wb }, 'strict'), /contradictory OOXML namespaces/);
  });
  it('Transitional package with a Strict workbook namespace is contradictory', async () => {
    const wb = v.workbook.replace('http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'http://purl.oclc.org/ooxml/spreadsheetml/main');
    await rejected(pkg({ workbook: wb }), /contradictory OOXML namespaces/);
  });
  it('r:id in the wrong relationship namespace is contradictory', async () => {
    await rejected(pkg({ workbook: v.workbook.split(T).join(S) }), /contradictory OOXML namespaces/);
  });
  it('sheet relationship of the other variant does not match', async () => {
    await rejected(pkg({ workbookRels: v.workbookRels.replace(T, S) }), /sheet relationship type mismatch/);
  });
  it('unknown namespace for the workbook root', async () => {
    await rejected(pkg({ workbook: v.workbook.replace('http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'urn:x') }), /invalid workbook part/);
  });
  it('prefixed default namespaces are read by URI, not by prefix', async () => {
    const wb = v.workbook.replace('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', '<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"')
      .replace('<sheets>', '<x:sheets>').replace('</sheets>', '</x:sheets>').replace('<sheet ', '<x:sheet ').replace('</workbook>', '</x:workbook>');
    expect((await run(pkg({ workbook: wb }))).err).toBeNull();
  });
});

describe('OOXML: content types', () => {
  it('duplicate Override and Default entries', async () => {
    await rejected(pkg({ contentTypes: v.contentTypes.replace('</Types>', '<Override PartName="/XL/workbook.xml" ContentType="a/b"/></Types>') }), /duplicate Override/);
    await rejected(pkg({ contentTypes: v.contentTypes.replace('</Types>', '<Default Extension="XML" ContentType="a/b"/></Types>') }), /duplicate Default/);
  });
  it('wrong root, unsafe PartName, malformed', async () => {
    await rejected(pkg({ contentTypes: '<Types/>' }), /invalid content types/);
    await rejected(pkg({ contentTypes: v.contentTypes.replace('PartName="/xl/workbook.xml"', 'PartName="/../x.xml"') }), /unsafe relationship target/);
    await rejected(pkg({ contentTypes: '<Types' }), /malformed XML part/);
  });

  it('rejects nested content-type tokens before SheetJS', async () => {
    const nested = v.contentTypes.replace('</Types>',
      '<Override PartName="/xl/container.xml" ContentType="application/xml"><Override PartName="/xl/alternate.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Override></Types>');
    await rejected(pkg({ contentTypes: nested }), /Override elements must be empty/);
  });

  it('rejects content-type overrides that could make SheetJS select a different workbook or sharedStrings part', async () => {
    const alternateWorkbook = v.contentTypes.replace('</Types>',
      '<Override PartName="/xl/alternate.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>');
    await rejected(pkg({ contentTypes: alternateWorkbook }, [{ name: 'xl/alternate.xml', data: v.workbook }]), /ambiguous workbook content types/);

    const sharedType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml';
    const withSharedStrings = v.contentTypes.replace('</Types>',
      `<Override PartName="/xl/sharedStrings.xml" ContentType="${sharedType}"/><Override PartName="/xl/alternate.xml" ContentType="${sharedType}"/></Types>`);
    const rels = v.workbookRels.replace('</Relationships>',
      `<Relationship Id="rIdS" Type="${T}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`);
    await rejected(pkg({ contentTypes: withSharedStrings, workbookRels: rels }, [
      { name: 'xl/sharedStrings.xml', data: '<sst/>' }, { name: 'xl/alternate.xml', data: '<sst/>' },
    ]), /ambiguous OOXML part selection/);
  });

  it('requires every workbook sheet part to use the preflighted worksheet path', async () => {
    const rels = v.workbookRels.replace('worksheets/sheet1.xml', 'data/hidden.xml');
    const contentTypes = v.contentTypes.replace('/xl/worksheets/sheet1.xml', '/xl/data/hidden.xml');
    await rejected(pkg({ workbookRels: rels, contentTypes }, [
      { name: 'xl/data/hidden.xml', data: '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>' },
    ]), /unsupported sheet part location/);
  });

  it('rejects orphan worksheet content-type overrides not referenced by the workbook', async () => {
    const contentTypes = v.contentTypes.replace('</Types>',
      '<Override PartName="/xl/worksheets/hidden.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
    await rejected(pkg({ contentTypes }, [
      { name: 'xl/worksheets/hidden.xml', data: '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>' },
    ]), /sheet content types do not match/);
  });
});

describe('OOXML: hostile XML and resource limits', () => {
  const bomb = '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]>';
  it('rejects comments, CDATA and processing instructions across every XML-like part before SheetJS', async () => {
    await rejected(pkg({ contentTypes: v.contentTypes.replace('</Types>', '<!--<Override PartName="/xl/alternate.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>--></Types>') }), /XML comments are not allowed/);
    await rejected(pkg({ workbook: v.workbook.replace('</sheets>', '<!--<sheet name="Hidden" sheetId="2" r:id="rId2"/>--></sheets>') }), /XML comments are not allowed/);
    await rejected(pkg({ workbook: v.workbook.replace('</sheets>', '<![CDATA[<sheet name="Hidden" sheetId="2" r:id="rId2"/>]]></sheets>') }), /XML CDATA sections are not allowed/);
    await rejected(pkg({ workbookRels: v.workbookRels.replace('</Relationships>', '<?sheetjs select="alternate"?></Relationships>') }), /XML processing instructions are not allowed/);
    await rejected(pkg({}, [{ name: 'xl/theme/theme1.xml', data: '<theme><!--<override/>--></theme>' }]), /XML comments are not allowed/);
    await rejected(pkg({}, [{ name: 'xl/drawings/legacy.vml', data: '<xml><![CDATA[<worksheet/>]]></xml>' }]), /XML CDATA sections are not allowed/);
  });
  it('rejects DOCTYPE (entity expansion and external entities) before anything is expanded', async () => {
    await rejected(pkg({ rootRels: `${bomb}<Relationships xmlns="${REL}">&c;</Relationships>` }), /DOCTYPE/);
    const xxe = '<!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]>';
    await rejected(pkg({ workbook: `${xxe}${v.workbook}` }), /DOCTYPE/);
    await rejected(pkg({ contentTypes: `<!DOCTYPE r SYSTEM "http://evil.example/x.dtd">${v.contentTypes}` }), /DOCTYPE/);
  });
  it('undefined entities, bad prefixes, duplicate attributes and trailing junk are malformed', async () => {
    await rejected(pkg({ workbook: v.workbook.replace('<sheets>', '<sheets>&x;') }), /malformed XML part/);
    await rejected(pkg({ workbook: v.workbook.replace('<sheet ', '<q:sheet ').replace('</sheets>', '</q:sheet></sheets>') }), /malformed XML part/);
    await rejected(pkg({ workbook: v.workbook.replace('sheetId="1"', 'sheetId="1" sheetId="2"') }), /malformed XML part/);
    await rejected(pkg({ workbook: `${v.workbook}<extra/>` }), /malformed XML part/);
  });
  it('enforces depth, element-count and attribute-count limits', () => {
    const deep = '<a>'.repeat(XML_LIMITS.maxDepth + 1) + '</a>'.repeat(XML_LIMITS.maxDepth + 1);
    expect(() => parseXml(deep, 'p')).toThrow(/nesting too deep/);
    expect(() => parseXml('<a>' + '<b/>'.repeat(XML_LIMITS.maxElements) + '</a>', 'p')).toThrow(/too many elements/);
    const attrs = Array.from({ length: XML_LIMITS.maxAttributesPerElement + 1 }, (_, i) => `a${i}="1"`).join(' ');
    expect(() => parseXml(`<a ${attrs}/>`, 'p')).toThrow(/too many attributes/);
    expect(() => parseXml('x'.repeat(XML_LIMITS.maxChars + 1), 'p')).toThrow(/too large/);
  });
  it('a manifest part over 1 MB, or one that is not UTF-8, is rejected', async () => {
    await rejected(pkg({ workbook: v.workbook.replace('<sheets>', `<!--${'x'.repeat(1024 * 1024)}--><sheets>`) }), /manifest part too large/);
    const notUtf8 = new Uint8Array([0x3c, 0x61, 0x2f, 0x3e, 0xff, 0xfe]);
    await rejected(minimalXlsxEntries().map((e) => (e.name === 'xl/workbook.xml' ? { ...e, data: notUtf8 } : e)), /not valid UTF-8/);
  });
  it('a 1 MB manifest of cheap elements is handled within limits (retained, parsed, rejected on content)', async () => {
    const big = `<r xmlns="${REL}">${'<a/>'.repeat(200_000)}</r>`;
    expect(big.length).toBeLessThan(1024 * 1024);
    await rejected(pkg({ rootRels: big }), /too many elements/);
  });
});
