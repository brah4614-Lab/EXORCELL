// Pre-SheetJS package-part boundary for XLSX (audit finding N1).
//
// SheetJS 0.20.3 does not choose the parts it parses by file extension. It reads:
//  - Overrides from [Content_Types].xml by content type (ct2type: workbook, shared strings, styles,
//    core/extended/custom properties, sheet metadata, people, external links, themes, calc chain);
//  - parts named by relationships: comments and threaded comments by relationship Type, and the
//    worksheet legacy VML drawing, chartsheet drawing and chart by relationship Id captured with
//    raw-text regular expressions (the relationship Type is not checked). Other relationship types
//    (images, printer settings, OLE objects, vendor metadata...) are never followed by SheetJS.
// sheetBudget.ts XML-scans every part except opaque media/binary extensions (partKinds.ts). This
// module proves, after Stage A and before SheetJS, that none of those selection paths can make
// SheetJS read an opaque (unscanned) part, and that every content-type-selected part is a
// canonical, existing, scanned .xml part. Anything ambiguous or inconsistent fails closed.
import { InvalidArchive, LimitExceeded, UnsupportedFile, XLSX_PREFLIGHT_LIMITS } from './limits.ts';
import type { ContentTypeTable } from './ooxml.ts';
import { isOpaquePart, partExtension } from './partKinds.ts';
import type { PackageScan } from './sheetBudget.ts';
import { normalizeEntryName } from './zipNames.ts';

const fail = (reason: string, detail: string): never => { throw new InvalidArchive(reason, detail); };

/** Content types that SheetJS 0.20.3 ct2type maps to a role it then parses as XML. */
export const SHEETJS_XML_ROLE_BY_CONTENT_TYPE: Readonly<Record<string, string>> = Object.freeze({
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml': 'workbooks',
  'application/vnd.ms-excel.sheet.macroEnabled.main+xml': 'workbooks',
  'application/vnd.ms-excel.sheet.binary.macroEnabled.main': 'workbooks',
  'application/vnd.ms-excel.addin.macroEnabled.main+xml': 'workbooks',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml': 'workbooks',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml': 'strs',
  'application/vnd.ms-excel.sharedStrings': 'strs',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml': 'styles',
  'application/vnd.ms-excel.styles': 'styles',
  'application/vnd.openxmlformats-package.core-properties+xml': 'coreprops',
  'application/vnd.openxmlformats-officedocument.custom-properties+xml': 'custprops',
  'application/vnd.openxmlformats-officedocument.extended-properties+xml': 'extprops',
  'application/vnd.ms-excel.person+xml': 'people',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml': 'metadata',
  'application/vnd.ms-excel.sheetMetadata': 'metadata',
  'application/vnd.ms-excel.externalLink': 'links',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml': 'links',
  'application/vnd.openxmlformats-officedocument.theme+xml': 'themes',
  'application/vnd.ms-excel.calcChain': 'calcchains',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml': 'calcchains',
});

/** Roles SheetJS 0.20.3 does not read with the options importWorkbook uses (cellStyles:false, bookDeps:false). */
const ROLES_NOT_READ = new Set(['themes', 'calcchains']);

/** Roles of which SheetJS parses only the first Override: more than one is ambiguous. */
const SINGLETON_ROLES = new Set(['workbooks', 'strs', 'styles', 'coreprops', 'extprops', 'custprops', 'metadata', 'people', 'calcchains']);

/**
 * SheetJS 0.20.3 follows a relationship *by Type* only for sheet comments (RELS.CMNT) and threaded
 * comments (RELS.TCMNT), comparing the full Type string. Match their final segment case-insensitively
 * (a superset of the exact comparison). Every other relationship it follows is selected by Id and is
 * covered by the drawing-reference rule or, for workbook sheets, by ooxml.ts.
 */
const XML_SELECTED_RELATIONSHIP_TYPES = new Set(['comments', 'threadedcomment', 'threadedcomments']);

/**
 * SheetJS keys relationships by the raw attribute text of Id; the scanner sees it entity-decoded.
 * They differ only if the decoded Id contains a character that had to be written as a reference.
 */
const ID_NEEDS_REFERENCE = /[&<>"']/;

/** XML content types other than images (an SVG image is opaque media, never parsed by SheetJS by type). */
function isXmlContentType(ct: string): boolean {
  const t = ct.trim().toLowerCase();
  if (t.startsWith('image/')) return false;
  return t.endsWith('+xml') || t.endsWith('/xml');
}

/** resolve_path() from SheetJS 0.20.3, ported exactly (including popping past the root). */
export function sheetJsResolvePath(target: string, base: string): string {
  if (target.charAt(0) === '/') return target.slice(1);
  const result = base.split('/');
  if (base.slice(-1) !== '/') result.pop();
  for (const step of target.split('/')) {
    if (step === '..') result.pop();
    else if (step !== '.') result.push(step);
  }
  return result.join('/');
}

/** The _xHHHH_ escape that SheetJS's unescapexml() applies after XML entity decoding. */
function sheetJsDecodeCodes(value: string): string {
  return value.replace(/_x([\da-fA-F]{4})_/gi, (_m, c: string) => String.fromCharCode(parseInt(c, 16)));
}

/** xl/worksheets/_rels/sheet1.xml.rels -> xl/worksheets/sheet1.xml; _rels/.rels -> '' (package). */
export function sourceOfRelationshipsPart(relsPart: string): string | null {
  if (!relsPart.endsWith('.rels')) return null;
  const at = relsPart.lastIndexOf('_rels/');
  if (at < 0 || (at > 0 && relsPart[at - 1] !== '/')) return null;
  const name = relsPart.slice(at + '_rels/'.length, -'.rels'.length);
  if (name.includes('/')) return null;
  return relsPart.slice(0, at) + name;
}

export interface PackageBoundaryInput {
  /** Normalized names of every regular-file entry. */
  readonly parts: ReadonlySet<string>;
  readonly contentTypes: ContentTypeTable;
  readonly scan: PackageScan;
}

export function validatePackageBoundary(input: PackageBoundaryInput): void {
  const { parts, contentTypes, scan } = input;
  const scanned = (part: string): boolean => scan.scanned.has(part);

  // Macros are not part of the supported analysis model. Reject VBA projects even when a file
  // has been renamed to .xlsx or the workbook main content type is otherwise non-macro-enabled.
  const vbaPart = [...parts].find((part) => /(^|\\/)vbaProject(?:Signature)?\\.bin$/i.test(part));
  const vbaContentType = [
    ...contentTypes.defaults.values(),
    ...contentTypes.overrides.map((override) => override.contentType),
  ].some((contentType) => /vbaProject/i.test(contentType));
  const vbaRelationship = [...scan.relationships.values()].flat().some((relationship) => /vbaProject/i.test(relationship.type));
  if (vbaPart || vbaContentType || vbaRelationship) {
    throw new UnsupportedFile('VBA macro projects are not supported.');
  }

  // A part with an unrecognized extension (or none) that is not well-formed XML is accepted only as
  // an opaque payload, and only when [Content_Types].xml explicitly declares a non-XML content type
  // that SheetJS does not parse. Otherwise the scan failure stands.
  const opaque = new Set(scan.opaque);
  for (const [part, error] of scan.unparsed) {
    const ct = contentTypes.typeOf(part);
    if (ct === undefined || isXmlContentType(ct) || SHEETJS_XML_ROLE_BY_CONTENT_TYPE[ct] !== undefined) throw error;
    opaque.add(part);
  }

  // Every regular part was either XML-scanned or classified opaque.
  for (const part of parts) {
    if (!scanned(part) && !opaque.has(part)) fail('package part was not preflighted', part);
  }

  // 1. Default mappings: an opaque extension may not be declared as XML content.
  for (const [ext, ct] of contentTypes.defaults) {
    if (isXmlContentType(ct) && isOpaquePart(`x.${ext}`)) {
      fail('unsafe content type mapping', `Default .${ext} maps an opaque binary extension to XML content type ${ct}`);
    }
  }

  // 2. Opaque parts: their effective content type must not be XML or a SheetJS-parsed role.
  for (const part of opaque) {
    const ct = contentTypes.typeOf(part);
    if (ct !== undefined && (isXmlContentType(ct) || SHEETJS_XML_ROLE_BY_CONTENT_TYPE[ct] !== undefined)) {
      fail('unsafe content type mapping', `${part}: opaque binary part declared as ${ct}`);
    }
  }

  // 3. Overrides that SheetJS selects by content type: canonical PartName, existing, scanned .xml.
  const roleCounts = new Map<string, number>();
  for (const o of contentTypes.overrides) {
    const role = SHEETJS_XML_ROLE_BY_CONTENT_TYPE[o.contentType];
    if (role === undefined) continue;
    const raw = o.rawPartName.slice(1);
    // SheetJS uses the PartName verbatim (minus the leading slash). Require it to name the same part
    // we resolved: no percent-encoding, no dot segments, no empty segments.
    if (/%|(^|\/)\.{1,2}(\/|$)|\/\//.test(raw) || normalizeEntryName(raw) !== o.part) {
      fail('noncanonical content type Override', `${o.rawPartName} (${o.contentType})`);
    }
    if (partExtension(o.part) !== 'xml') {
      fail('unsafe content type mapping', `${o.rawPartName}: SheetJS parses ${role} parts as XML, so the part must be a .xml part`);
    }
    if (!parts.has(o.part)) {
      if (ROLES_NOT_READ.has(role)) continue; // SheetJS never reads it with our options; nothing to select
      fail('dangling content type Override', `${o.rawPartName} (${o.contentType})`);
    }
    if (!scanned(o.part)) fail('content-type-selected part was not XML-preflighted', o.rawPartName);
    if (role === 'people') {
      const count = scan.peopleRecords.get(o.part) ?? 0;
      if (count > XLSX_PREFLIGHT_LIMITS.maxPeopleRecords) {
        throw new LimitExceeded('A', 'xml-people-records', count, XLSX_PREFLIGHT_LIMITS.maxPeopleRecords);
      }
    }
    const n = (roleCounts.get(role) ?? 0) + 1;
    roleCounts.set(role, n);
    if (n > 1 && SINGLETON_ROLES.has(role)) fail('ambiguous OOXML part selection', `more than one Override for SheetJS role ${role}`);
  }

  // 4. Relationships: SheetJS resolves Targets with its own resolve_path and selects comments by
  //    Type and drawings/VML/charts by Id. None of those may land on an opaque part.
  //    A part whose comment or drawing-anchor addresses SheetJS turns into worksheet cells adds its
  //    dense-slot footprint once for every relationship that resolves to it (comments are selected
  //    by Type, VML by the worksheet's legacyDrawing Id whatever the Type: count any relationship).
  let denseSlots = scan.worksheetDenseSlots;
  for (const [relsPart, rels] of scan.relationships) {
    const source = sourceOfRelationshipsPart(relsPart);
    const referenced = source === null ? undefined : scan.referenceIds.get(source);
    for (const rel of rels) {
      if (ID_NEEDS_REFERENCE.test(rel.id)) fail('invalid relationship', `${relsPart}: Id ${JSON.stringify(rel.id)} is written with character references`);
      const resolved = normalizeEntryName(sheetJsResolvePath(sheetJsDecodeCodes(rel.target), source ?? relsPart));
      const stubSlots = scan.cellStubSlots.get(resolved) ?? 0;
      if (stubSlots > 0) {
        denseSlots += stubSlots;
        if (denseSlots > XLSX_PREFLIGHT_LIMITS.maxDenseSlots) {
          throw new LimitExceeded('A', 'worksheet-dense-slots', denseSlots, XLSX_PREFLIGHT_LIMITS.maxDenseSlots);
        }
      }
      if (rel.targetMode === 'External') continue;
      const target = resolved;
      if (!parts.has(target) || !opaque.has(target)) continue;
      const kind = rel.type.slice(rel.type.lastIndexOf('/') + 1).toLowerCase();
      if (XML_SELECTED_RELATIONSHIP_TYPES.has(kind)) {
        fail('relationship targets an opaque part', `${relsPart}: ${rel.id} (${rel.type}) -> ${target}`);
      }
      if (referenced?.has(rel.id)) {
        fail('drawing reference targets an opaque part', `${relsPart}: ${rel.id} is referenced as a drawing by ${source ?? ''} but targets ${target}`);
      }
    }
  }
}
