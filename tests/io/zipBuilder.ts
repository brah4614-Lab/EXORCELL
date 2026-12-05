// Test-only ZIP writer with control over every header field, for adversarial fixtures.
import { deflateRawSync } from 'node:zlib';

export function crc32(data: Uint8Array): number {
  let c = ~0;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

export interface EntrySpec {
  name: string;
  data?: Uint8Array | string;
  method?: 0 | 8;
  /** Use a data descriptor: 'sig' (with 0x08074b50) or 'nosig'. */
  descriptor?: 'sig' | 'nosig';
  utf8?: boolean;
  /** Raw compressed payload to use instead of compressing `data`. */
  rawCompressed?: Uint8Array;
  /** Overrides applied to the central directory record only. */
  central?: Partial<{ crc: number; comp: number; uncomp: number; flags: number; method: number; offset: number; nameBytes: Uint8Array; extra: Uint8Array }>;
  /** Overrides applied to the local header only. */
  local?: Partial<{ crc: number; comp: number; uncomp: number; flags: number; method: number; nameBytes: Uint8Array; extra: Uint8Array }>;
  /** Overrides for the data descriptor fields. */
  desc?: Partial<{ crc: number; comp: number; uncomp: number }>;
}

export interface ZipOptions {
  prepend?: Uint8Array;
  eocd?: Partial<{ disk: number; cdDisk: number; entriesOnDisk: number; total: number; cdSize: number; cdOffset: number }>;
  zip64Locator?: boolean;
  comment?: string;
}

const enc = new TextEncoder();
const bytesOf = (d: Uint8Array | string | undefined) => (typeof d === 'string' ? enc.encode(d) : d ?? new Uint8Array());

class Buf {
  parts: Uint8Array[] = [];
  length = 0;
  push(b: Uint8Array) { this.parts.push(b); this.length += b.length; }
  u16(v: number) { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); this.push(b); }
  u32(v: number) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); this.push(b); }
  concat(): Uint8Array {
    const out = new Uint8Array(this.length);
    let o = 0;
    for (const p of this.parts) { out.set(p, o); o += p.length; }
    return out;
  }
}

export function buildZip(entries: EntrySpec[], opts: ZipOptions = {}): Uint8Array {
  const body = new Buf();
  if (opts.prepend) body.push(opts.prepend);
  const central = new Buf();
  for (const e of entries) {
    const data = bytesOf(e.data);
    const method = e.method ?? (e.name.endsWith('/') ? 0 : 8);
    const comp = e.rawCompressed ?? (method === 8 ? new Uint8Array(deflateRawSync(data)) : data);
    const crc = crc32(data);
    const nameBytes = enc.encode(e.name);
    let flags = (e.utf8 ?? true) ? 0x0800 : 0;
    if (e.descriptor) flags |= 0x0008;
    const offset = body.length;
    // Local header
    const l = e.local ?? {};
    body.u32(0x04034b50); body.u16(20); body.u16(l.flags ?? flags); body.u16(l.method ?? method);
    body.u16(0); body.u16(0x21);
    body.u32(l.crc ?? (e.descriptor ? 0 : crc)); body.u32(l.comp ?? (e.descriptor ? 0 : comp.length));
    body.u32(l.uncomp ?? (e.descriptor ? 0 : data.length));
    const lName = l.nameBytes ?? nameBytes;
    const lExtra = l.extra ?? new Uint8Array();
    body.u16(lName.length); body.u16(lExtra.length); body.push(lName); body.push(lExtra);
    body.push(comp);
    if (e.descriptor) {
      const d = e.desc ?? {};
      if (e.descriptor === 'sig') body.u32(0x08074b50);
      body.u32(d.crc ?? crc); body.u32(d.comp ?? comp.length); body.u32(d.uncomp ?? data.length);
    }
    // Central record
    const c = e.central ?? {};
    const cName = c.nameBytes ?? nameBytes;
    const cExtra = c.extra ?? new Uint8Array();
    central.u32(0x02014b50); central.u16(20); central.u16(20); central.u16(c.flags ?? flags); central.u16(c.method ?? method);
    central.u16(0); central.u16(0x21);
    central.u32(c.crc ?? crc); central.u32(c.comp ?? comp.length); central.u32(c.uncomp ?? data.length);
    central.u16(cName.length); central.u16(cExtra.length); central.u16(0); central.u16(0); central.u16(0);
    central.u32(e.name.endsWith('/') ? 0x10 : 0); central.u32(c.offset ?? offset);
    central.push(cName); central.push(cExtra);
  }
  const cdOffset = body.length;
  const cd = central.concat();
  body.push(cd);
  if (opts.zip64Locator) { body.u32(0x07064b50); body.u32(0); body.u32(0); body.u32(0); body.u32(1); }
  const ev = opts.eocd ?? {};
  const comment = enc.encode(opts.comment ?? '');
  body.u32(0x06054b50); body.u16(ev.disk ?? 0); body.u16(ev.cdDisk ?? 0);
  body.u16(ev.entriesOnDisk ?? entries.length); body.u16(ev.total ?? entries.length);
  body.u32(ev.cdSize ?? cd.length); body.u32(ev.cdOffset ?? cdOffset); body.u16(comment.length); body.push(comment);
  return body.concat();
}

const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DOC_REL = {
  transitional: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  strict: 'http://purl.oclc.org/ooxml/officeDocument/relationships',
};
const MAIN = {
  transitional: 'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  strict: 'http://purl.oclc.org/ooxml/spreadsheetml/main',
};
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export interface PackageXml { contentTypes: string; rootRels: string; workbook: string; workbookRels: string }

/** Semantically valid manifest XML for a one-sheet workbook (Transitional or Strict). */
export function validPackageXml(variant: 'transitional' | 'strict' = 'transitional'): PackageXml {
  const r = DOC_REL[variant];
  return {
    contentTypes: `${XML_DECL}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    rootRels: `${XML_DECL}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${r}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    workbook: `${XML_DECL}<workbook xmlns="${MAIN[variant]}" xmlns:r="${r}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    workbookRels: `${XML_DECL}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${r}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  };
}

/** Entries of a minimal valid XLSX package. `xml` overrides individual manifest parts. */
export function minimalXlsxEntries(extra: EntrySpec[] = [], xml: Partial<PackageXml> = {}, variant: 'transitional' | 'strict' = 'transitional'): EntrySpec[] {
  const x = { ...validPackageXml(variant), ...xml };
  return [
    { name: '[Content_Types].xml', data: x.contentTypes },
    { name: '_rels/.rels', data: x.rootRels },
    { name: 'xl/workbook.xml', data: x.workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: x.workbookRels },
    { name: 'xl/worksheets/sheet1.xml', data: `${XML_DECL}<worksheet xmlns="${MAIN[variant]}"><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>` },
    ...extra,
  ];
}
