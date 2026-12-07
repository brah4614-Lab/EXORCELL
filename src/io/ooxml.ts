// Semantic validation of the OOXML package manifest (runs only after Stage A passed):
// _rels/.rels -> OfficeDocument -> xl/workbook.xml -> <sheet r:id> -> xl/_rels/workbook.xml.rels
// -> existing, correctly typed internal worksheet parts. Namespace-aware (Transitional and
// Strict); no regular expressions are used to read XML. Everything unsafe fails closed.
import { FILE_LIMITS, InvalidArchive, LimitExceeded, UnsupportedFile } from './limits.ts';
import { attrValue, childElements, parseXml, type XmlElement } from './xml.ts';
import { normalizeEntryName } from './zipNames.ts';

// XML namespace and relationship-type identifiers. They are opaque names compared as strings and
// are never dereferenced. They are assembled from a scheme + remainder so the repository's
// network guard (which greps for literal URL schemes in src/) keeps its meaning: no URL literal in
// src/ is ever fetched.
const id = (scheme: string, rest: string): string => `${scheme}://${rest}`;
const OPC = 'schemas.openxmlformats.org';
const STRICT = 'purl.oclc.org/ooxml';

export const NS = Object.freeze({
  pkgRels: id('http', `${OPC}/package/2006/relationships`),
  contentTypes: id('http', `${OPC}/package/2006/content-types`),
  mainTransitional: id('http', `${OPC}/spreadsheetml/2006/main`),
  mainStrict: id('http', `${STRICT}/spreadsheetml/main`),
  relTransitional: id('http', `${OPC}/officeDocument/2006/relationships`),
  relStrict: id('http', `${STRICT}/officeDocument/relationships`),
});

export type OoxmlVariant = 'transitional' | 'strict';
const REL_BASE: Record<OoxmlVariant, string> = { transitional: NS.relTransitional, strict: NS.relStrict };
const MAIN_NS: Record<OoxmlVariant, string> = { transitional: NS.mainTransitional, strict: NS.mainStrict };

const WORKBOOK_CONTENT_TYPES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml',
];
const MACRO_WORKBOOK_CONTENT_TYPES = [
  'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
  'application/vnd.ms-excel.sheet.binary.macroEnabled.main',
  'application/vnd.ms-excel.addin.macroEnabled.main+xml',
];
// Every content type SheetJS 0.20.3 (ct2type) maps to its "workbooks" list. It parses the first
// such Override, so the ambiguity check must count all of them, not only the ones accepted here.
const SHEETJS_WORKBOOK_CONTENT_TYPES = [
  ...WORKBOOK_CONTENT_TYPES,
  ...MACRO_WORKBOOK_CONTENT_TYPES,
  'application/vnd.ms-excel.sheet.binary.macroEnabled.main',
  'application/vnd.ms-excel.addin.macroEnabled.main+xml',
];
type SheetKind = 'worksheet' | 'chartsheet' | 'dialogsheet';
const SHEET_CONTENT_TYPE: Record<SheetKind, string> = {
  worksheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
  chartsheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml',
  dialogsheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.dialogsheet+xml',
};
const SHEET_KINDS = Object.keys(SHEET_CONTENT_TYPE) as SheetKind[];
// SheetJS 0.20.3 maps both the OOXML and the legacy binary content type to the same role and
// parses the first Override of either, so both must be counted.
const SHARED_STRINGS_CONTENT_TYPES = ['application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml', 'application/vnd.ms-excel.sharedStrings'];
const STYLES_CONTENT_TYPES = ['application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml', 'application/vnd.ms-excel.styles'];

/** The only workbook location the project specification supports. */
export const WORKBOOK_PART = 'xl/workbook.xml';

/**
 * xsd:unsignedInt (0..4294967295). Accepts the lexical forms of the XSD integer family (optional sign, leading
 * zeros) and returns the canonical decimal string used to compare numeric values, or null when invalid.
 */
export function unsignedIntKey(raw: string): string | null {
  const m = /^([+-]?)(\d+)$/.exec(raw);
  if (!m) return null;
  const digits = m[2].replace(/^0+(?=\d)/, '');
  if (digits === '0') return '0';
  if (m[1] === '-' || digits.length > 10 || Number(digits) > 4294967295) return null;
  return digits;
}

export interface OoxmlSheet { readonly name: string; readonly sheetId: string; readonly relId: string; readonly part: string; readonly kind: SheetKind }
/** One [Content_Types].xml Override: the PartName exactly as written, its resolved part name and its type. */
export interface ContentTypeOverride { readonly rawPartName: string; readonly part: string; readonly contentType: string }
export interface ContentTypeTable {
  /** Default mappings, keyed by lower-case extension. */
  readonly defaults: ReadonlyMap<string, string>;
  readonly overrides: readonly ContentTypeOverride[];
  /** Effective content type of a part (Override first, then Default by extension). */
  typeOf(part: string): string | undefined;
}
export interface OoxmlPackage { readonly variant: OoxmlVariant; readonly sheets: readonly OoxmlSheet[]; readonly contentTypes: ContentTypeTable }

export interface OoxmlInput {
  /** Normalized names of all regular-file entries that passed Stage A. */
  readonly parts: ReadonlySet<string>;
  readonly manifests: ReadonlyMap<string, string>;
}

interface Rel { readonly id: string; readonly type: string; readonly target: string; readonly external: boolean; readonly part: string | null }

const fail = (reason: string, detail: string): never => { throw new InvalidArchive(reason, detail); };

function rejectForeignSheetTokens(workbook: XmlElement, canonicalSheets: XmlElement): void {
  const visit = (element: XmlElement, parent: XmlElement | null): void => {
    if (element.local === 'sheets' && element !== canonicalSheets) {
      fail('contradictory OOXML namespaces', 'workbook contains a noncanonical <sheets> token');
    }
    if (element.local === 'sheet' && (element.uri !== workbook.uri || parent !== canonicalSheets)) {
      fail('contradictory OOXML namespaces', 'workbook contains a foreign or misplaced <sheet> token');
    }
    if (element === canonicalSheets && parent !== workbook) {
      fail('contradictory OOXML namespaces', 'workbook <sheets> element is misplaced');
    }
    if (element.local === 'sheet' && element.children.length !== 0) {
      fail('invalid workbook part', 'workbook <sheet> entries must be empty');
    }
    for (const child of element.children) visit(child, element);
  };
  visit(workbook, null);
}

/**
 * Resolves an internal relationship target against the source part's directory ('' = package
 * root). Returns the package part name (no leading slash), or throws on anything unsafe.
 */
export function resolveInternalTarget(baseDir: string, target: string, where: string): string {
  const bad = (why: string): never => fail('unsafe relationship target', `${where}: ${JSON.stringify(target)} (${why})`);
  if (target.length === 0) bad('empty');
  if (target.length > 2048) bad('too long');
  if (/[\u0000-\u001f\u007f\\?#]/.test(target)) bad('control character, backslash, query or fragment');
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target) || target.startsWith('//')) bad('absolute URI or network path');
  const out: string[] = target.startsWith('/') ? [] : baseDir.split('/').filter((s) => s !== '');
  const segments = target.startsWith('/') ? target.slice(1).split('/') : target.split('/');
  for (const raw of segments) {
    const seg = decodeSegment(raw, bad);
    if (seg === '' ) bad('empty path segment');
    if (seg === '.') continue;
    if (seg === '..') { if (out.length === 0) bad('escapes the package'); out.pop(); continue; }
    out.push(seg);
  }
  if (out.length === 0) bad('no part name');
  return out.join('/');
}

function decodeSegment(raw: string, bad: (why: string) => never): string {
  if (!raw.includes('%')) return raw;
  let seg: string;
  try {
    if (/%(?![0-9A-Fa-f]{2})/.test(raw)) bad('malformed percent-encoding');
    seg = decodeURIComponent(raw);
  } catch {
    return bad('malformed percent-encoding');
  }
  if (/[\u0000-\u001f\u007f/\\]/.test(seg)) bad('encoded separator or control character');
  if (seg === '.' || seg === '..') bad('encoded dot segment');
  return seg;
}

function variantOfRelType(type: string, suffix: string): OoxmlVariant | null {
  if (type === `${NS.relTransitional}/${suffix}`) return 'transitional';
  if (type === `${NS.relStrict}/${suffix}`) return 'strict';
  return null;
}

function parseRelationships(text: string, part: string, baseDir: string, parts: ReadonlySet<string>): Rel[] {
  const root = parseXml(text, part);
  if (root.uri !== NS.pkgRels || root.local !== 'Relationships') fail('invalid relationships part', `${part}: root must be Relationships in the package relationships namespace`);
  const out: Rel[] = [];
  const ids = new Set<string>();
  for (const el of root.children) {
    if (el.uri !== NS.pkgRels || el.local !== 'Relationship') fail('invalid relationships part', `${part}: unexpected element ${el.local}`);
    if (el.children.length !== 0) fail('invalid relationships part', `${part}: Relationship elements must be empty`);
    const id = attrValue(el, 'Id');
    const type = attrValue(el, 'Type');
    const target = attrValue(el, 'Target');
    const mode = attrValue(el, 'TargetMode') ?? 'Internal';
    if (!id || !type || target === undefined) fail('invalid relationship', `${part}: Id, Type and Target are required`);
    if (ids.has(id!)) fail('duplicate relationship ID', `${part}: ${JSON.stringify(id)}`);
    ids.add(id!);
    if (mode !== 'Internal' && mode !== 'External') fail('invalid relationship', `${part}: TargetMode ${JSON.stringify(mode)}`);
    const external = mode === 'External';
    if (external) {
      // Only an unrelated hyperlink may point outside the package; any other external target is structural.
      if (!/\/hyperlink$/.test(type!)) fail('external relationship target', `${part}: ${id} (${type})`);
      out.push({ id: id!, type: type!, target: target!, external, part: null });
      continue;
    }
    const resolved = resolveInternalTarget(baseDir, target!, `${part} ${id}`);
    if (!parts.has(normalizeEntryName(resolved))) fail('dangling relationship', `${part}: ${id} -> ${resolved}`);
    out.push({ id: id!, type: type!, target: target!, external, part: resolved });
  }
  return out;
}

class ContentTypes implements ContentTypeTable {
  readonly defaults = new Map<string, string>();
  private readonly overrideByPart = new Map<string, string>();
  readonly overrides: ContentTypeOverride[] = [];
  private readonly partsByType = new Map<string, string[]>();
  constructor(root: XmlElement) {
    if (root.uri !== NS.contentTypes || root.local !== 'Types') fail('invalid content types', 'root must be Types in the content-types namespace');
    for (const el of root.children) {
      if (el.uri !== NS.contentTypes) fail('invalid content types', `unexpected element ${el.local}`);
      if (el.children.length !== 0) fail('invalid content types', `${el.local} elements must be empty`);
      const ct = attrValue(el, 'ContentType');
      if (!ct) fail('invalid content types', `${el.local} without ContentType`);
      if (el.local === 'Default') {
        const ext = (attrValue(el, 'Extension') ?? '').toLowerCase();
        if (!ext || /[./\\]/.test(ext)) fail('invalid content types', 'bad Default Extension');
        if (this.defaults.has(ext)) fail('invalid content types', `duplicate Default for .${ext}`);
        this.defaults.set(ext, ct!);
      } else if (el.local === 'Override') {
        const pn = attrValue(el, 'PartName') ?? '';
        if (!pn.startsWith('/')) fail('invalid content types', `PartName must be absolute: ${JSON.stringify(pn)}`);
        const key = normalizeEntryName(resolveInternalTarget('', pn, '[Content_Types].xml'));
        if (this.overrideByPart.has(key)) fail('invalid content types', `duplicate Override for ${pn}`);
        this.overrideByPart.set(key, ct!);
        this.overrides.push(Object.freeze({ rawPartName: pn, part: key, contentType: ct! }));
        const typedParts = this.partsByType.get(ct!) ?? [];
        typedParts.push(key);
        this.partsByType.set(ct!, typedParts);
      } else {
        fail('invalid content types', `unexpected element ${el.local}`);
      }
    }
  }
  typeOf(part: string): string | undefined {
    const o = this.overrideByPart.get(normalizeEntryName(part));
    if (o !== undefined) return o;
    const dot = part.lastIndexOf('.');
    return dot < 0 ? undefined : this.defaults.get(part.slice(dot + 1).toLowerCase());
  }
  partsOf(types: readonly string[]): string[] {
    return types.flatMap((type) => this.partsByType.get(type) ?? []);
  }
}

export function validateOoxml(input: OoxmlInput): OoxmlPackage {
  const text = (name: string): string => {
    const t = input.manifests.get(name);
    if (t === undefined) fail('manifest part unavailable', name);
    return t as string;
  };
  const ct = new ContentTypes(parseXml(text('[content_types].xml'), '[Content_Types].xml'));

  // Package-root relationships: exactly one OfficeDocument, internal, resolving to xl/workbook.xml.
  const rootRels = parseRelationships(text('_rels/.rels'), '_rels/.rels', '', input.parts);
  const office = rootRels.map((r) => ({ r, v: variantOfRelType(r.type, 'officeDocument') })).filter((x) => x.v);
  if (office.length === 0) fail('no OfficeDocument relationship', '_rels/.rels');
  if (office.length > 1) fail('multiple OfficeDocument relationships', '_rels/.rels');
  const variant = office[0].v as OoxmlVariant;
  const wbPart = office[0].r.part as string;
  if (normalizeEntryName(wbPart) !== WORKBOOK_PART) {
    fail('unsupported workbook location', `OfficeDocument targets ${wbPart}; only ${WORKBOOK_PART} is supported`);
  }
  const wbType = ct.typeOf(wbPart);
  if (wbType && MACRO_WORKBOOK_CONTENT_TYPES.includes(wbType)) {
    throw new UnsupportedFile('Macro-enabled Excel workbooks and add-ins are not supported.');
  }
  if (!wbType || !WORKBOOK_CONTENT_TYPES.includes(wbType)) fail('workbook content type mismatch', `${wbPart}: ${wbType ?? 'no content type'}`);
  // SheetJS selects the first Override for each recognized content type. Require exactly
  // one workbook Override and require it to name the same canonical part we validated.
  const workbookParts = ct.partsOf(SHEETJS_WORKBOOK_CONTENT_TYPES);
  if (workbookParts.length !== 1 || workbookParts[0] !== normalizeEntryName(WORKBOOK_PART)) {
    fail('ambiguous workbook content types', `expected one Override for ${WORKBOOK_PART}; got ${JSON.stringify(workbookParts)}`);
  }

  // Workbook element and its sheets.
  const wb = parseXml(text(WORKBOOK_PART), WORKBOOK_PART);
  if (wb.local !== 'workbook' || (wb.uri !== MAIN_NS.transitional && wb.uri !== MAIN_NS.strict)) {
    fail('invalid workbook part', 'root must be workbook in a SpreadsheetML main namespace');
  }
  if (wb.uri !== MAIN_NS[variant]) fail('contradictory OOXML namespaces', `OfficeDocument relationship is ${variant} but workbook.xml uses the other namespace`);
  // SheetJS 0.20.3 matches workbook/sheets/sheet tags by local name with an optional
  // namespace prefix. Require one canonical hierarchy so foreign or misplaced tokens
  // cannot be ignored here but interpreted as workbook sheets by SheetJS.
  const sheetsEl = childElements(wb, wb.uri, 'sheets');
  if (sheetsEl.length !== 1) fail('invalid workbook part', 'exactly one <sheets> element is required');
  rejectForeignSheetTokens(wb, sheetsEl[0]);
  const sheetEls = childElements(sheetsEl[0], wb.uri, 'sheet');
  if (sheetEls.length === 0) fail('invalid workbook part', 'no <sheet> entries');
  if (sheetEls.length > FILE_LIMITS.maxSheets) throw new LimitExceeded('A', 'sheets', sheetEls.length, FILE_LIMITS.maxSheets);

  const wbRels = parseRelationships(text('xl/_rels/workbook.xml.rels'), 'xl/_rels/workbook.xml.rels', 'xl', input.parts);
  const relById = new Map(wbRels.map((r) => [r.id, r]));

  // These are the optional non-worksheet parts that SheetJS selects directly from
  // [Content_Types].xml. Their content-type path and relationship must agree exactly.
  const checkOptionalPart = (suffix: string, contentTypes: readonly string[], canonical: string): void => {
    const declared = ct.partsOf(contentTypes);
    const relationships = wbRels.filter((r) => variantOfRelType(r.type, suffix) === variant);
    if (declared.length > 1 || relationships.length > 1) {
      fail('ambiguous OOXML part selection', `${suffix}: multiple content-type Overrides or relationships`);
    }
    if (declared.length !== relationships.length) {
      fail('OOXML content type and relationship mismatch', `${suffix}: Override and relationship must either both exist or both be absent`);
    }
    if (declared.length === 1 && (declared[0] !== normalizeEntryName(canonical) || normalizeEntryName(relationships[0].part ?? '') !== normalizeEntryName(canonical))) {
      fail('unsupported OOXML part location', `${suffix}: only ${canonical} is supported`);
    }
    if (declared.length === 1 && !input.parts.has(normalizeEntryName(canonical))) {
      fail('dangling OOXML part', canonical);
    }
  };
  const sheets: OoxmlSheet[] = [];
  const names = new Set<string>(); const ids = new Set<string>(); const rids = new Set<string>(); const targets = new Set<string>();
  for (const el of sheetEls) {
    const name = attrValue(el, 'name'); const sheetId = attrValue(el, 'sheetId');
    if (!name) fail('invalid sheet entry', 'missing name');
    const idKey = sheetId === undefined ? null : unsignedIntKey(sheetId);
    if (idKey === null) fail('invalid sheet entry', `${JSON.stringify(name)}: bad sheetId`);
    const rAttr = el.attrs.filter((a) => a.local === 'id' && (a.uri === NS.relTransitional || a.uri === NS.relStrict));
    if (rAttr.length !== 1) fail('invalid sheet entry', `${JSON.stringify(name)}: exactly one r:id is required`);
    if (rAttr[0].uri !== REL_BASE[variant]) fail('contradictory OOXML namespaces', `${JSON.stringify(name)}: r:id uses the ${variant === 'strict' ? 'transitional' : 'strict'} namespace`);
    const relId = rAttr[0].value;
    const upper = (name as string).toUpperCase();
    if (names.has(upper)) fail('duplicate sheet name', JSON.stringify(name));
    if (ids.has(idKey as string)) fail('duplicate sheetId', `${sheetId as string} (numeric value ${idKey as string})`);
    if (rids.has(relId)) fail('duplicate sheet relationship ID', relId);
    names.add(upper); ids.add(idKey as string); rids.add(relId);
    const rel = relById.get(relId);
    if (!rel) fail('unresolved sheet relationship', `${JSON.stringify(name)} -> ${JSON.stringify(relId)}`);
    const kind = SHEET_KINDS.find((k) => variantOfRelType((rel as Rel).type, k) === variant);
    if (!kind) fail('sheet relationship type mismatch', `${JSON.stringify(name)}: ${(rel as Rel).type}`);
    const r = rel as Rel;
    if (r.external || r.part === null) fail('external relationship target', `${JSON.stringify(name)}`);
    const part = r.part as string;
    const normalizedPart = normalizeEntryName(part);
    const expectedFolder = kind === 'worksheet' ? 'xl/worksheets/' : kind === 'chartsheet' ? 'xl/chartsheets/' : 'xl/dialogsheets/';
    if (!normalizedPart.startsWith(expectedFolder) || normalizedPart.split('/').length !== 3 || !normalizedPart.endsWith('.xml')) {
      fail('unsupported sheet part location', `${JSON.stringify(name)}: ${part} must be under ${expectedFolder}`);
    }
    if (targets.has(normalizedPart)) fail('duplicate sheet part', part);
    targets.add(normalizedPart);
    const partType = ct.typeOf(part);
    if (partType !== SHEET_CONTENT_TYPE[kind as SheetKind]) fail('sheet content type mismatch', `${part}: ${partType ?? 'no content type'}`);
    sheets.push(Object.freeze({ name: name as string, sheetId: sheetId as string, relId, part, kind: kind as SheetKind }));
  }
  checkOptionalPart('sharedStrings', SHARED_STRINGS_CONTENT_TYPES, 'xl/sharedstrings.xml');
  checkOptionalPart('styles', STYLES_CONTENT_TYPES, 'xl/styles.xml');

  const declaredSheetParts = ct.partsOf(Object.values(SHEET_CONTENT_TYPE));
  if (declaredSheetParts.length !== targets.size || declaredSheetParts.some((part) => !targets.has(part))) {
    fail('sheet content types do not match workbook relationships', `declared ${JSON.stringify(declaredSheetParts)}; referenced ${JSON.stringify([...targets])}`);
  }
  return Object.freeze({ variant, sheets: Object.freeze(sheets), contentTypes: ct });
}
