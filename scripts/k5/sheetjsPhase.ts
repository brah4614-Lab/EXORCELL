// K5: measure SheetJS parse-phase memory at EXORCELL's pre-SheetJS worksheet limits.
// Generates a synthetic XLSX at 99,960 cell elements and a dense address footprint near 1M.
// Runs Stage A first, then parses a defensive byte copy in a worker thread, reporting VmHWM.
// This is a reproducible CI measurement, not a universal memory guarantee for every browser/OS.
// Usage: node scripts/k5/sheetjsPhase.ts gen <file> | node scripts/k5/sheetjsPhase.ts run <file>
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as XLSX from 'xlsx';
import { stageA } from '../../src/io/guards.ts';
import { classifyXlsx } from '../../src/io/fileType.ts';
import { buildZip, minimalXlsxEntries, validPackageXml } from '../../tests/io/zipBuilder.ts';
import { XLSX_PREFLIGHT_LIMITS } from '../../src/io/limits.ts';

const MIB = 1024 * 1024;
const linuxStatusMiB = (key: string) => Number(readFileSync('/proc/self/status', 'utf8').match(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm'))![1]) / 1024;
const currentRssMiB = () => process.platform === 'linux' ? linuxStatusMiB('VmRSS') : process.memoryUsage().rss / MIB;
const PREFLIGHT_MAX_CELLS = 100_000;
const PREFLIGHT_MAX_DENSE_SLOTS = 1_000_000;
const CI_PEAK_OVER_BASE_CEILING_MIB = process.platform === 'linux' ? 384 : 512;

if (!isMainThread) {
  const bytes = new Uint8Array(readFileSync(workerData.file));
  parentPort!.postMessage({ kind: 'loaded' });
  parentPort!.once('message', async () => {
    const a = await stageA(bytes);
    classifyXlsx(a);
    const worksheetBudgets = [...a.worksheetBudgets.values()];
    const preflightCells = worksheetBudgets.reduce((sum, value) => sum + value.cellElements, 0);
    const denseSlots = worksheetBudgets.reduce((sum, value) => sum + value.denseSlots, 0);
    if (preflightCells > PREFLIGHT_MAX_CELLS || denseSlots > PREFLIGHT_MAX_DENSE_SLOTS) {
      throw new Error(`preflight allowed an over-budget workbook: cells=${preflightCells}, denseSlots=${denseSlots}`);
    }
    const sheetJsBytes = bytes.slice();
    const parseOptions: XLSX.ParsingOptions & { people?: unknown[] } = {
      type: 'array', dense: true, cellFormula: true, cellHTML: false, cellText: false,
      cellDates: false, cellStyles: false, cellNF: false, sheetStubs: false, bookVBA: false,
    };
    const wb = XLSX.read(sheetJsBytes, parseOptions);
    const firstSheet = wb.Sheets[wb.SheetNames[0]] as { '!data'?: ({ v?: unknown } | undefined)[][]; A1?: { v?: unknown } };
    const rows = firstSheet['!data']?.length;
    const firstCellValue = firstSheet['!data']?.[0]?.[0]?.v ?? firstSheet.A1?.v;
    const book = wb as unknown as { Workbook?: { Names?: unknown[] } };
    const definedNames = book.Workbook?.Names?.length ?? 0;
    let parsedPeople: number | undefined;
    let externalLinkXmlBytes: number | undefined;
    if (workerData.externalLink) {
      // Stage A stores archive part names after Unicode case-fold normalization.
      const linkPart = 'xl/externallinks/externallink1.xml';
      if (!a.packageScan.scanned.has(linkPart)) throw new Error('Stage A did not XML-scan the content-type-selected external-link part');
      if (a.actualTotalBytes < XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes) throw new Error('External-link stress fixture is below the configured per-part XML byte ceiling');
      externalLinkXmlBytes = XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes;
    }
    if (workerData.people) {
      const preflightPeople = a.packageScan.peopleRecords.get('xl/persons/person.xml') ?? 0;
      if (preflightPeople !== 10_000) throw new Error(`Stage A counted ${preflightPeople} person records, expected 10,000`);
      // SheetJS 0.20.3 stores parse_people_xml() output on the caller's options object (opts.people),
      // not on the returned workbook. Observe that exact parser output without changing its behavior.
      if (!Array.isArray(parseOptions.people) || parseOptions.people.length !== 10_000) {
        throw new Error(`SheetJS materialized ${Array.isArray(parseOptions.people) ? parseOptions.people.length : 'no'} people entries on parse options`);
      }
      parsedPeople = parseOptions.people.length;
    }
    if (workerData.metadata) {
      const expectedLastSharedString = 's' + (workerData.combinedEnvelope ? 199_999 : 299_998).toString(36).padStart(6, '0');
      if (firstCellValue !== expectedLastSharedString) throw new Error('SheetJS did not resolve the final shared-string entry');
      if (definedNames !== 25_000) throw new Error(`SheetJS parsed ${definedNames} defined names, expected 25,000`);
    }
    parentPort!.postMessage({ kind: 'done', expandedBytes: a.actualTotalBytes, preflightCells, denseSlots, rows, definedNames, firstCellValue, parsedPeople, externalLinkXmlBytes });
  });
} else if (process.argv[2] === 'gen') {
  // 60 rows × 1,666 ordinary cells + one XFD cell per row = 99,? elements,
  // and almost 1M dense slots. Keep well within worksheet and total XML byte limits.
  const rows = 60;
  const ordinaryColumns = 1665;
  const sheet: XLSX.WorkSheet = { '!ref': 'A1:XFD60' };
  let cells = 0;
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < ordinaryColumns; col++) {
      sheet[XLSX.utils.encode_cell({ r, c: col })] = { t: 'n', v: r * ordinaryColumns + col + 0.5 };
      cells++;
    }
    sheet[XLSX.utils.encode_cell({ r, c: 16383 })] = { t: 'n', v: r + 0.25 };
    cells++;
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'S');
  const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer);
  writeFileSync(process.argv[3], bytes);
  console.log(`wrote ${process.argv[3]} ${statSync(process.argv[3]).size} bytes, ${cells} cells, ${rows} rows, dense footprint near 1M slots`);
} else if (process.argv[2] === 'gen-metadata') {
  // One valid XLSX pushes three parser-owned metadata paths near their independent ceilings:
  // sharedStrings: 299,999 si + 299,999 t + root = 599,999 XML elements, ~6.6 MiB;
  // styles: 350,000 cellXfs, ~1.75 MiB;
  // definedNames: 25,000 names in workbook.xml, ~1.4 MiB.
  // Combined XML elements stay below 1,000,000 and each XML part below 8 MiB.
  const sharedStringCount = 299_999;
  const styleCount = 350_000;
  const definedNameCount = 25_000;
  const strings = Array.from({ length: sharedStringCount }, (_, i) => `<si><t>s${i.toString(36).padStart(6, '0')}</t></si>`).join('');
  const sharedStrings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="${sharedStringCount}">${strings}</sst>`;
  const xfs = '<xf/>'.repeat(styleCount);
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="0"/><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="${styleCount}">${xfs}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const names = Array.from({ length: definedNameCount }, (_, i) => `<definedName name="n${i.toString(36)}">0</definedName>`).join('');
  const base = validPackageXml();
  const workbookXml = base.workbook.replace('</sheets>', `</sheets><definedNames>${names}</definedNames>`);
  const workbookXmlBytes = new TextEncoder().encode(workbookXml).length;
  if (workbookXmlBytes > 1024 * 1024) throw new Error(`metadata fixture workbook.xml exceeds the 1 MiB manifest limit: ${workbookXmlBytes} bytes`);
  const xml = {
    ...base,
    contentTypes: base.contentTypes.replace('</Types>', '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'),
    workbook: workbookXml,
    workbookRels: base.workbookRels.replace('</Relationships>', '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
  };
  const entries = minimalXlsxEntries([
    { name: 'xl/sharedStrings.xml', data: sharedStrings },
    { name: 'xl/styles.xml', data: styles },
  ], xml);
  const worksheet = entries.find((entry) => entry.name === 'xl/worksheets/sheet1.xml');
  if (worksheet === undefined) throw new Error('minimal XLSX fixture is missing its worksheet');
  worksheet.data = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" s="349999" t="s"><v>299998</v></c></row></sheetData></worksheet>';
  const bytes = buildZip(entries);
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, sharedStrings: sharedStringCount, styles: styleCount, definedNames: definedNameCount }));
} else if (process.argv[2] === 'gen-combined-envelope') {
  // Combined XLSX envelope: simultaneously exercise the maximum worksheet cell/dense-slot
  // fixture, high shared-string/style/defined-name counts, threaded-comment people, and an
  // 8 MiB external-link part. XML aggregate elements/bytes remain within Stage-A package budgets.
  const sharedStringCount = 200_000;
  const styleCount = 250_000;
  const definedNameCount = 25_000;
  const strings = Array.from({ length: sharedStringCount }, (_, i) => `<si><t>s${i.toString(36).padStart(6, '0')}</t></si>`).join('');
  const sharedStrings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="${sharedStringCount}">${strings}</sst>`;
  const xfs = '<xf/>'.repeat(styleCount);
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="0"/><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="${styleCount}">${xfs}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const names = Array.from({ length: definedNameCount }, (_, i) => `<definedName name="n${i.toString(36)}">0</definedName>`).join('');
  const people = Array.from({ length: 10_000 }, (_, i) => `<person displayName="Person ${i}" id="{${i}}" userId="user-${i}" providerId="Office"/>`).join('');
  const peopleXml = `<?xml version="1.0" encoding="UTF-8"?><personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">${people}</personList>`;
  const linkPrefix = `<?xml version="1.0" encoding="UTF-8"?><externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><extLst><ext uri="{00000000-0000-0000-0000-000000000000}"><vendor:payload xmlns:vendor="urn:exorcell:stress">`;
  const linkSuffix = '</vendor:payload></ext></extLst></externalLink>';
  const linkPadding = XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes - new TextEncoder().encode(linkPrefix).length - new TextEncoder().encode(linkSuffix).length;
  if (linkPadding < 0) throw new Error('Combined external-link XML framing exceeds the per-part byte budget');
  const externalLinkXml = linkPrefix + 'x'.repeat(linkPadding) + linkSuffix;
  if (new TextEncoder().encode(externalLinkXml).length !== XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes) {
    throw new Error('Combined external-link part does not equal the exact 8 MiB boundary');
  }

  const rows = 60;
  const ordinaryColumns = 1_665;
  let cellElements = 0;
  const sheetRows: string[] = [];
  for (let r = 0; r < rows; r++) {
    const cells: string[] = [];
    for (let col = 0; col < ordinaryColumns; col++) {
      const ref = XLSX.utils.encode_cell({ r, c: col });
      if (r === 0 && col === 0) cells.push(`<c r="${ref}" s="${styleCount - 1}" t="s"><v>${sharedStringCount - 1}</v></c>`);
      else cells.push(`<c r="${ref}"><v>${r * ordinaryColumns + col + 0.5}</v></c>`);
      cellElements++;
    }
    const farRef = XLSX.utils.encode_cell({ r, c: 16_383 });
    cells.push(`<c r="${farRef}"><v>${r + 0.25}</v></c>`);
    cellElements++;
    sheetRows.push(`<row r="${r + 1}">${cells.join('')}</row>`);
  }
  if (cellElements !== 99_960) throw new Error(`Combined XLSX worksheet has ${cellElements} cells, expected 99,960`);
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:XFD60"/><sheetData>${sheetRows.join('')}</sheetData></worksheet>`;

  const base = validPackageXml();
  const workbookXml = base.workbook.replace('</sheets>', `</sheets><definedNames>${names}</definedNames>`);
  const workbookXmlBytes = new TextEncoder().encode(workbookXml).length;
  if (workbookXmlBytes > 1024 * 1024) throw new Error(`Combined workbook.xml exceeds 1 MiB: ${workbookXmlBytes} bytes`);
  const xml = {
    ...base,
    contentTypes: base.contentTypes.replace('</Types>',
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/xl/externalLinks/externalLink1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml"/>' +
      '<Override PartName="/xl/persons/person.xml" ContentType="application/vnd.ms-excel.person+xml"/></Types>'),
    workbook: workbookXml,
    workbookRels: base.workbookRels.replace('</Relationships>',
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="externalLinks/externalLink1.xml"/></Relationships>'),
  };
  const entries = minimalXlsxEntries([
    { name: 'xl/sharedStrings.xml', data: sharedStrings },
    { name: 'xl/styles.xml', data: styles },
    { name: 'xl/externalLinks/externalLink1.xml', data: externalLinkXml },
    { name: 'xl/persons/person.xml', data: peopleXml },
  ], xml);
  const worksheet = entries.find((entry) => entry.name === 'xl/worksheets/sheet1.xml');
  if (worksheet === undefined) throw new Error('Combined XLSX fixture is missing its worksheet');
  worksheet.data = sheetXml;
  const bytes = buildZip(entries);
  if (bytes.length > 25 * 1024 * 1024) throw new Error(`Combined XLSX fixture exceeds the 25 MiB file-size limit: ${bytes.length}`);
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({
    file: process.argv[3], fileBytes: bytes.length, sharedStrings: sharedStringCount,
    styles: styleCount, definedNames: definedNameCount, people: 10_000,
    externalLinkXmlBytes: externalLinkXml.length, worksheetCells: cellElements,
    worksheetDenseSlots: 60 * 16_385,
    uncompressedXmlBytes: new TextEncoder().encode(sharedStrings).length +
      new TextEncoder().encode(styles).length + new TextEncoder().encode(workbookXml).length +
      new TextEncoder().encode(peopleXml).length + new TextEncoder().encode(externalLinkXml).length +
      new TextEncoder().encode(sheetXml).length,
  }));
} else if (process.argv[2] === 'gen-external-link') {
  // The pinned SheetJS 0.20.3 XML external-link handler is a no-op; its package-part lookup
  // still inflates and passes the content-type-selected XML bytes to that handler. Exercise the
  // full 8 MiB per-part ceiling with one well-formed extension payload.
  const prefix = `<?xml version="1.0" encoding="UTF-8"?><externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><extLst><ext uri="{00000000-0000-0000-0000-000000000000}"><vendor:payload xmlns:vendor="urn:exorcell:stress">`;
  const suffix = '</vendor:payload></ext></extLst></externalLink>';
  const paddingBytes = XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes - prefix.length - suffix.length;
  if (paddingBytes < 0) throw new Error('External-link stress XML framing exceeds the part budget');
  const externalLinkXml = prefix + 'x'.repeat(paddingBytes) + suffix;
  if (new TextEncoder().encode(externalLinkXml).length !== XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes) throw new Error('External-link stress fixture does not meet its exact byte budget');
  const base = validPackageXml();
  const xml = {
    ...base,
    contentTypes: base.contentTypes.replace('</Types>', '<Override PartName="/xl/externalLinks/externalLink1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml"/></Types>'),
    workbookRels: base.workbookRels.replace('</Relationships>', '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/externalLink" Target="externalLinks/externalLink1.xml"/></Relationships>'),
  };
  const bytes = buildZip(minimalXlsxEntries([{ name: 'xl/externalLinks/externalLink1.xml', data: externalLinkXml }], xml));
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], zipBytes: bytes.length, externalLinkXmlBytes: externalLinkXml.length }));
} else if (process.argv[2] === 'gen-people') {
  // People metadata is a parser-owned array: exercise the explicit preflight object-count ceiling.
  const count = 10_000;
  const people = Array.from({ length: count }, (_, i) => `<person displayName="Person ${i}" id="{${i}}" userId="user-${i}" providerId="Office"/>`).join('');
  const peopleXml = `<?xml version="1.0" encoding="UTF-8"?><personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">${people}</personList>`;
  const base = validPackageXml();
  const xml = { ...base, contentTypes: base.contentTypes.replace('</Types>', '<Override PartName="/xl/persons/person.xml" ContentType="application/vnd.ms-excel.person+xml"/></Types>') };
  const bytes = buildZip(minimalXlsxEntries([{ name: 'xl/persons/person.xml', data: peopleXml }], xml));
  writeFileSync(process.argv[3], bytes);
  console.log(JSON.stringify({ file: process.argv[3], bytes: statSync(process.argv[3]).size, people: count }));
} else if (process.argv[2] === 'run' || process.argv[2] === 'run-metadata' || process.argv[2] === 'run-people' || process.argv[2] === 'run-external-link' || process.argv[2] === 'run-combined-envelope') {
  const combinedEnvelope = process.argv[2] === 'run-combined-envelope';
  const w = new Worker(new URL(import.meta.url), { workerData: {
    file: process.argv[3],
    metadata: process.argv[2] === 'run-metadata' || combinedEnvelope,
    people: process.argv[2] === 'run-people' || combinedEnvelope,
    externalLink: process.argv[2] === 'run-external-link' || combinedEnvelope,
    combinedEnvelope,
  } });
  await new Promise((resolve) => w.once('message', resolve));
  const base = currentRssMiB();
  let sampledPeak = base;
  const sampler = setInterval(() => { sampledPeak = Math.max(sampledPeak, currentRssMiB()); }, 5);
  w.postMessage('go');
  let done: Record<string, unknown>;
  try {
    done = await new Promise<Record<string, unknown>>((resolve, reject) => {
      w.once('message', resolve);
      w.once('error', reject);
    });
  } finally {
    clearInterval(sampler);
    sampledPeak = Math.max(sampledPeak, currentRssMiB());
  }
  const peak = process.platform === 'linux' ? linuxStatusMiB('VmHWM') : sampledPeak;
  const peakOverBaseMiB = Math.round(peak - base);
  const evidence = {
    baseRssMiB: Math.round(base), peakRssMiB: Math.round(peak), peakOverBaseMiB,
    measurement: process.platform === 'linux' ? 'VmHWM' : 'process.memoryUsage().rss sampled every 5 ms',
    ...done, node: process.version, platform: process.platform,
  };
  console.log(JSON.stringify(evidence));
  await w.terminate();
  await w.terminate();
  if (process.argv[2] === 'run-combined-envelope') {
    if (peakOverBaseMiB > 1_024) throw new Error(`Combined XLSX parse peak exceeded emergency 1,024 MiB CI ceiling: ${peakOverBaseMiB} MiB`);
  } else if (peakOverBaseMiB > CI_PEAK_OVER_BASE_CEILING_MIB) {
    throw new Error(`SheetJS parse-phase peak exceeded CI ceiling of ${CI_PEAK_OVER_BASE_CEILING_MIB} MiB`);
  }
} else {
  throw new Error('Usage: scripts/k5/sheetjsPhase.ts gen <file> | run <file> | gen-metadata <file> | run-metadata <file> | gen-combined-envelope <file> | run-combined-envelope <file>');
}
