import { SaxesParser, type SaxesTagNS } from 'saxes';
import { FILE_LIMITS, InvalidArchive, LimitExceeded, XLSX_PREFLIGHT_LIMITS } from './limits.ts';
import { NS } from './ooxml.ts';
import { isOpaquePart, partExtension } from './partKinds.ts';

const MAIN_NS = new Set([NS.mainTransitional, NS.mainStrict]);
// SheetJS 0.20.3 tokenizes worksheet tags without enforcing namespace URIs.
// These structural local names must therefore stay in the worksheet's validated namespace.
const WORKSHEET_STRUCTURAL_TAGS = new Set(['worksheet', 'dimension', 'sheetData', 'row', 'c']);

export { XLSX_PREFLIGHT_LIMITS };

/** Excel's grid: ranges outside it are malformed. */
const EXCEL_MAX_ROWS = 1_048_576;
const EXCEL_MAX_COLUMNS = 16_384;

/** One Relationship element as SheetJS 0.20.3 would see it (attribute local names, no namespace check). */
export interface ScannedRelationship {
  readonly id: string;
  readonly type: string;
  readonly target: string;
  readonly targetMode: string | undefined;
}

export interface WorksheetXmlBudget {
  readonly cellElements: number;
  readonly denseSlots: number;
  readonly maxRow: number;
  readonly maxColumn: number;
}

const fail = (part: string, reason: string, detail?: string): never => {
  throw new InvalidArchive(reason, detail ? part + ': ' + detail : part);
};

function attr(tag: SaxesTagNS, name: string): string | undefined {
  return Object.values(tag.attributes).find((a) => a.uri === '' && a.local === name)?.value;
}

function address(value: string, part: string): { row: number; column: number } {
  const m = /^\$?([A-Za-z]{1,3})\$?([1-9][0-9]*)$/.exec(value);
  if (m === null) throw new InvalidArchive('invalid worksheet cell reference', part + ': ' + value);
  let column = 0;
  for (const ch of m[1].toUpperCase()) column = column * 26 + ch.charCodeAt(0) - 64;
  const row = Number(m[2]);
  if (!Number.isSafeInteger(row) || row < 1 || row > XLSX_PREFLIGHT_LIMITS.maxWorksheetRowIndex) {
    throw new LimitExceeded('A', 'worksheet-row-index', Number.isFinite(row) ? row : Number.MAX_SAFE_INTEGER, XLSX_PREFLIGHT_LIMITS.maxWorksheetRowIndex);
  }
  if (column < 1 || column > XLSX_PREFLIGHT_LIMITS.maxColumns) {
    throw new LimitExceeded('A', 'worksheet-column-index', column, XLSX_PREFLIGHT_LIMITS.maxColumns);
  }
  return { row, column };
}

/** Bounds (1-based) of a plain upper-case A1 range ("B2" or "A1:C3") inside Excel's grid, or null. */
export function excelRangeBounds(ref: string): { r1: number; c1: number; r2: number; c2: number } | null {
  const m = /^([A-Z]{1,3})([1-9][0-9]{0,6})(?::([A-Z]{1,3})([1-9][0-9]{0,6}))?$/.exec(ref);
  if (!m) return null;
  const col = (letters: string): number => { let c = 0; for (const ch of letters) c = c * 26 + ch.charCodeAt(0) - 64; return c; };
  const c1 = col(m[1]); const r1 = Number(m[2]);
  const c2 = m[3] ? col(m[3]) : c1; const r2 = m[4] ? Number(m[4]) : r1;
  if (c1 > EXCEL_MAX_COLUMNS || c2 > EXCEL_MAX_COLUMNS || r1 > EXCEL_MAX_ROWS || r2 > EXCEL_MAX_ROWS) return null;
  if (c2 < c1 || r2 < r1) return null;
  return { r1, c1, r2, c2 };
}

/** A plain upper-case A1 range ("B2" or "A1:C3") inside Excel's grid; returns its cell count or null. */
export function excelRangeArea(ref: string): number | null {
  const b = excelRangeBounds(ref);
  return b === null ? null : (b.r2 - b.r1 + 1) * (b.c2 - b.c1 + 1);
}

/** SheetJS 0.20.3 attregexg + parsexmltag key normalization: every value it could store under `key`. */
function sheetJsAttributeValues(tag: string, key: string): string[] {
  const out: string[] = [];
  for (const m of tag.matchAll(/\s([^"\s?>\/]+)\s*=\s*((?:")([^"]*)(?:")|(?:')([^']*)(?:')|([^'">\s]+))/g)) {
    const cc = m[0].slice(1);
    let c = cc.indexOf('=');
    let q = cc.slice(0, c).trim();
    while (cc.charCodeAt(c + 1) === 32) ++c;
    const quoted = cc.charCodeAt(c + 1) === 34 || cc.charCodeAt(c + 1) === 39 ? 1 : 0;
    const v = cc.slice(c + 1 + quoted, cc.length - quoted);
    const colon = q.indexOf(':');
    if (colon < 0) { if (q.indexOf('_') > 0) q = q.slice(0, q.indexOf('_')); } else q = q.slice(colon + 1);
    if (q === key || q.toLowerCase() === key) out.push(v);
  }
  return out;
}

const HYPERLINK_TAG = /<(?:\w+:)?hyperlink [^<>]*>/g;

/**
 * SheetJS 0.20.3 finds worksheet hyperlinks with /<(?:\w+:)?hyperlink [^<>]*>/ on the raw text and
 * then, in parse_ws_xml_hlinks, creates a cell object for EVERY cell of each hyperlink's ref range.
 * A 1.6 KB worksheet with ref="A1:CV100000" cost ~0.9 GB; "A1:XFD100000" exhausted memory. This
 * collector sees exactly the tags that regex sees and reports each candidate ref value.
 */
class HyperlinkRangeCollector {
  private carry = '';
  private readonly part: string;
  private readonly onRef: (ref: string) => void;
  constructor(part: string, onRef: (ref: string) => void) { this.part = part; this.onRef = onRef; }
  push(text: string): void {
    const s = this.carry + text;
    let consumed = 0;
    for (const m of s.matchAll(HYPERLINK_TAG)) {
      for (const ref of sheetJsAttributeValues(m[0], 'ref')) this.onRef(ref);
      consumed = (m.index ?? 0) + m[0].length;
    }
    // Keep an unterminated tag (and a possible split '<hyperlink ') for the next chunk.
    const open = s.lastIndexOf('<');
    let keepFrom = Math.max(consumed, s.length - 32);
    if (open >= consumed && s.indexOf('>', open) < 0) keepFrom = Math.min(keepFrom, open);
    if (s.length - keepFrom > MAX_REFERENCE_CARRY) fail(this.part, 'unterminated hyperlink tag');
    this.carry = s.slice(Math.max(keepFrom, consumed));
  }
}

interface PartScanner {
  write(bytes: Uint8Array): void;
  finish(): WorksheetXmlBudget | null;
}

const MAX_RELATIONSHIPS_PER_PART = 10_000;
const MAX_REFERENCE_IDS_PER_PART = 10_000;
const MAX_REFERENCE_CARRY = 64 * 1024;
const REFERENCE_PREFIXES = ['legacyDrawing r:id="', 'drawing r:id="'];
const CHART_TAG = '<c:chart ';

/**
 * SheetJS 0.20.3 resolves three drawing references with raw-text regular expressions rather than
 * by XML structure: /legacyDrawing r:id="(.*?)"/ (worksheets), /drawing r:id="(.*?)"/
 * (chartsheets) and /<c:chart [^<>]*r:id="([^<>"]*)"/ (chartsheet drawings). The id it captures
 * selects a relationship by Id regardless of the relationship's Type. This collector records a
 * superset of the ids those expressions can capture, over the whole decoded part text, so the
 * package boundary can require each such relationship to point at an XML-scanned part.
 */
class ReferenceIdCollector {
  private carry = '';
  readonly ids = new Set<string>();
  private readonly part: string;
  constructor(part: string) { this.part = part; }

  push(text: string): void {
    const s = this.carry + text;
    let keepFrom = Math.max(0, s.length - 32);
    for (const prefix of REFERENCE_PREFIXES) {
      for (let i = s.indexOf(prefix); i >= 0; i = s.indexOf(prefix, i + 1)) {
        const start = i + prefix.length;
        const end = s.indexOf('"', start);
        if (end < 0) { keepFrom = Math.min(keepFrom, i); break; }
        this.add(s.slice(start, end));
      }
    }
    for (let t = s.indexOf(CHART_TAG); t >= 0; t = s.indexOf(CHART_TAG, t + 1)) {
      let close = -1;
      for (let j = t + 1; j < s.length; j++) { const c = s.charCodeAt(j); if (c === 0x3c || c === 0x3e) { close = j; break; } }
      if (close < 0) { keepFrom = Math.min(keepFrom, t); break; }
      const body = s.slice(t, close);
      for (const m of body.matchAll(/r:id="([^"]*)"/g)) this.add(m[1]);
    }
    if (s.length - keepFrom > MAX_REFERENCE_CARRY) fail(this.part, 'unterminated drawing relationship reference');
    this.carry = s.slice(keepFrom);
  }

  private add(id: string): void {
    this.ids.add(id);
    if (this.ids.size > MAX_REFERENCE_IDS_PER_PART) fail(this.part, 'too many drawing relationship references');
  }
}

function collectRelationship(tag: SaxesTagNS, part: string, out: ScannedRelationship[]): void {
  // SheetJS matches the literal tag name "<Relationship" and reads attributes by name. Collect
  // every element whose local name is Relationship and reject duplicate attribute local names, so
  // a prefixed duplicate cannot mean one thing to SheetJS and another here.
  const byLocal = new Map<string, string>();
  for (const a of Object.values(tag.attributes)) {
    if (a.uri.endsWith('/xmlns/') || a.prefix === 'xmlns' || a.name === 'xmlns') continue;
    if (byLocal.has(a.local)) fail(part, 'Relationship has duplicate attribute names', a.local);
    byLocal.set(a.local, a.value);
  }
  out.push({ id: byLocal.get('Id') ?? '', type: byLocal.get('Type') ?? '', target: byLocal.get('Target') ?? '', targetMode: byLocal.get('TargetMode') });
  if (out.length > MAX_RELATIONSHIPS_PER_PART) fail(part, 'relationships part has too many relationships');
}

/**
 * Addresses SheetJS 0.20.3 turns into worksheet cells outside <sheetData>. An absent cell becomes
 * a {t:"z"} stub, so each address grows a dense row array exactly as a cell does:
 *  - sheet_insert_comments(): every comment / threaded comment `ref`, decoded by decode_cell(),
 *    which accumulates every digit as the row and every A-Z letter as the column (no grid check);
 *  - parse_vml(): every legacy-drawing shape's <x:Row>/<x:Column> text (ws_get_cell_stub).
 * One 2 KB comment at row 4,000,000,000 made the later cell walk run for minutes; 100,000 comments
 * along column XFD took 38 s. This records a superset of those addresses in any scanned part —
 * every `ref` SheetJS's attribute parser could read on an element whose local name contains
 * "comment", and every non-negative Row/Column value — applies the worksheet row/column caps, and
 * reports the dense-slot footprint (rows + sum of row widths) they could add to one worksheet.
 */
class CellStubCollector {
  private maxRow = 0;
  private readonly rowMax = new Map<number, number>();
  private anchorRow = 0;
  private anchorColumn = 0;
  private readonly anchorRows = new Set<number>();
  private anchorText: string | null = null;
  private readonly part: string;
  constructor(part: string) { this.part = part; }

  open(tag: SaxesTagNS): void {
    if (tag.local === 'Row' || tag.local === 'Column') { this.anchorText = ''; return; }
    if (!/comment/i.test(tag.local)) return;
    for (const a of Object.values(tag.attributes)) {
      let q = a.name;
      const colon = q.indexOf(':');
      if (colon < 0) { if (q.indexOf('_') > 0) q = q.slice(0, q.indexOf('_')); } else q = q.slice(colon + 1);
      if (q === 'ref' || q.toLowerCase() === 'ref') this.addComment(a.value);
    }
  }

  text(value: string): void {
    if (this.anchorText !== null) {
      this.anchorText += value;
      if (this.anchorText.length > 64) fail(this.part, 'drawing anchor text is too long');
    }
  }

  close(tag: SaxesTagNS): void {
    if (this.anchorText === null || (tag.local !== 'Row' && tag.local !== 'Column')) return;
    const n = +this.anchorText.trim(); // SheetJS: R = +m.slice(...).trim()
    this.anchorText = null;
    if (!(n >= 0)) return; // NaN or negative: SheetJS falls back to the comment's own ref
    if (!Number.isInteger(n)) fail(this.part, 'drawing anchor is not a whole number');
    if (tag.local === 'Row') {
      check(n + 1, 'worksheet-row-index', XLSX_PREFLIGHT_LIMITS.maxWorksheetRowIndex);
      this.anchorRows.add(n + 1);
      this.anchorRow = Math.max(this.anchorRow, n + 1);
    } else {
      check(n + 1, 'worksheet-column-index', XLSX_PREFLIGHT_LIMITS.maxColumns);
      this.anchorColumn = Math.max(this.anchorColumn, n + 1);
    }
    this.enforce();
  }

  private addComment(ref: string): void {
    // decode_cell() from SheetJS 0.20.3, kept 1-based: R = digits, C = A-Z letters, anywhere.
    let row = 0; let column = 0;
    for (let i = 0; i < ref.length; i++) {
      const cc = ref.charCodeAt(i);
      if (cc >= 48 && cc <= 57) row = 10 * row + (cc - 48);
      else if (cc >= 65 && cc <= 90) column = 26 * column + (cc - 64);
    }
    if (row < 1 || column < 1) return; // SheetJS skips r < 0 or c < 0
    check(row, 'worksheet-row-index', XLSX_PREFLIGHT_LIMITS.maxWorksheetRowIndex);
    check(column, 'worksheet-column-index', XLSX_PREFLIGHT_LIMITS.maxColumns);
    this.maxRow = Math.max(this.maxRow, row);
    this.rowMax.set(row, Math.max(this.rowMax.get(row) ?? 0, column));
    this.enforce();
  }

  private enforce(): void {
    const slots = this.denseSlots;
    if (slots > XLSX_PREFLIGHT_LIMITS.maxDenseSlots) throw new LimitExceeded('A', 'worksheet-dense-slots', slots, XLSX_PREFLIGHT_LIMITS.maxDenseSlots);
  }

  /** Dense slots these addresses could occupy in one worksheet (0 if none). */
  get denseSlots(): number {
    let total = this.maxRow;
    for (const c of this.rowMax.values()) total += c;
    // Drawing anchors: Row and Column values are paired per shape by SheetJS; bound every pairing.
    if (this.anchorRows.size > 0 && this.anchorColumn > 0) total += this.anchorRow + this.anchorRows.size * this.anchorColumn;
    return total;
  }
}

function check(value: number, limit: 'worksheet-row-index' | 'worksheet-column-index', max: number): void {
  if (value > max) throw new LimitExceeded('A', limit, Number.isFinite(value) ? Math.min(value, Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER, max);
}

/**
 * SheetJS 0.20.3 tokenizes OOXML with tag-matching regular expressions rather than
 * an XML parser. A literal tag inside a comment or CDATA section can therefore be
 * interpreted as package metadata by SheetJS while being ignored by the semantic
 * validator. Parse every XML-like ZIP part with the same strict streaming parser
 * before SheetJS and reject constructs that create that parser differential.
 */
class PackageXmlScanner implements PartScanner {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });
  private readonly parser = new SaxesParser({ xmlns: true });
  private readonly part: string;
  private readonly onElement: () => void;
  private rootSeen = false;
  private depth = 0;
  private elements = 0;
  readonly refs: ReferenceIdCollector;
  readonly stubs: CellStubCollector;
  readonly relationships: ScannedRelationship[] | null;
  /** Unrecognized-extension parts: a well-formedness failure is recorded, not thrown (see packageParts.ts). */
  private readonly tolerant: boolean;
  failure: InvalidArchive | null = null;

  constructor(part: string, onElement: () => void, tolerant = false) {
    this.part = part;
    this.onElement = onElement;
    this.tolerant = tolerant;
    this.refs = new ReferenceIdCollector(part);
    this.stubs = new CellStubCollector(part);
    this.relationships = part.endsWith('.rels') ? [] : null;
    this.parser.on('doctype', () => fail(this.part, 'XML DOCTYPE/DTD is not allowed'));
    this.parser.on('comment', () => fail(this.part, 'XML comments are not allowed before SheetJS'));
    this.parser.on('cdata', () => fail(this.part, 'XML CDATA sections are not allowed before SheetJS'));
    this.parser.on('processinginstruction', () => fail(this.part, 'XML processing instructions are not allowed before SheetJS'));
    this.parser.on('opentag', (_tag: SaxesTagNS) => {
      this.rootSeen = true;
      this.depth++;
      this.elements++;
      this.onElement();
      if (this.depth > XLSX_PREFLIGHT_LIMITS.maxXmlDepth) fail(this.part, 'XML nesting is too deep');
      if (this.elements > XLSX_PREFLIGHT_LIMITS.maxXmlElements) fail(this.part, 'XML has too many elements');
      const attrs = Object.values(_tag.attributes).filter((a) => !a.uri.endsWith('/xmlns/'));
      if (attrs.length > XLSX_PREFLIGHT_LIMITS.maxAttributesPerElement) fail(this.part, 'XML element has too many attributes');
      if (this.relationships && _tag.local === 'Relationship') collectRelationship(_tag, this.part, this.relationships);
      this.stubs.open(_tag);
    });
    this.parser.on('text', (text: string) => this.stubs.text(text));
    this.parser.on('closetag', (tag: SaxesTagNS) => { this.depth--; this.stubs.close(tag); });
  }

  write(bytes: Uint8Array): void {
    if (this.failure) return;
    this.guard(() => {
      let value = '';
      try { value = this.decoder.decode(bytes, { stream: true }); }
      catch { fail(this.part, 'XML is not valid UTF-8'); }
      this.writeText(value);
    });
  }

  finish(): null {
    if (this.failure) return null;
    this.guard(() => {
      let tail = '';
      try { tail = this.decoder.decode(); }
      catch { fail(this.part, 'XML is not valid UTF-8'); }
      this.writeText(tail);
      if (!this.rootSeen) fail(this.part, 'malformed XML part', 'no document element');
      try { this.parser.close(); }
      catch (e) {
        if (e instanceof InvalidArchive || e instanceof LimitExceeded) throw e;
        fail(this.part, 'malformed XML part', e instanceof Error ? e.message.split('\n')[0] : String(e));
      }
    });
    return null;
  }

  private guard(step: () => void): void {
    try { step(); }
    catch (e) {
      if (this.tolerant && e instanceof InvalidArchive) { this.failure = e; return; }
      throw e;
    }
  }

  private writeText(value: string): void {
    this.refs.push(value);
    for (let start = 0; start < value.length;) {
      let end = Math.min(start + 8192, value.length);
      const last = value.charCodeAt(end - 1);
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end--;
      try { this.parser.write(value.slice(start, end)); }
      catch (e) {
        if (e instanceof InvalidArchive || e instanceof LimitExceeded) throw e;
        fail(this.part, 'malformed XML part', e instanceof Error ? e.message.split('\n')[0] : String(e));
      }
      start = end;
    }
  }
}

class WorksheetScanner {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });
  private readonly parser = new SaxesParser({ xmlns: true });
  private rootSeen = false;
  private ignored = false;
  private namespace = '';
  private depth = 0;
  private elements = 0;
  private row: number | null = null;
  private rowDepth: number | null = null;
  private nextColumn = 1;
  private cells = 0;
  private maxRow = 0;
  private maxColumn = 0;
  private dimensionSlots = 0;
  private readonly rowMax = new Map<number, number>();
  private readonly seen = new Set<string>();

  private readonly part: string;
  private readonly onCell: () => void;
  private readonly onElement: () => void;
  private readonly onMerge: () => void;
  readonly refs: ReferenceIdCollector;
  private readonly hyperlinks: HyperlinkRangeCollector;
  // Formula text accounting. SheetJS 0.20.3 copies a shared formula's master text, shifted, into
  // every dependent cell (shift_formula_xlsx), and the model then parses each copy. Superset: every
  // <f> (any namespace) with text adds its length; every empty <f> counts as a dependent of the
  // longest shared master in this sheet (SheetJS keeps shared masters per sheet).
  private formulaDepth = 0;
  private formulaLength = 0;
  private formulaShared = false;
  private sharedDependents = 0;
  private longestSharedMaster = 0;
  // SheetJS records every <f t="array" ref="X:Y"> and, for each later cell, scans all of them
  // (quadratic: 45,000 x 45,000 took 29.5 s). Superset: any f with an attribute value "array".
  private arrayFormulas = 0;
  private arrayScan = 0;
  private readonly onFormulaCharacters: (characters: number) => void;

  constructor(part: string, onCell: () => void, onElement: () => void, onMerge: () => void, onHyperlinkCells: (cells: number) => void, onFormulaCharacters: (characters: number) => void) {
    this.part = part;
    this.onMerge = onMerge;
    this.onFormulaCharacters = onFormulaCharacters;
    this.refs = new ReferenceIdCollector(part);
    this.hyperlinks = new HyperlinkRangeCollector(part, (ref) => {
      const area = excelRangeArea(ref);
      if (area === null) fail(part, 'invalid worksheet hyperlink range', ref);
      onHyperlinkCells(area as number);
      // Every covered cell becomes a dense-array cell: the rows it spans grow to its last column.
      // (Bounded: the covered-cell budget above caps the rows walked here at 100,000 per workbook.)
      const b = excelRangeBounds(ref)!;
      for (let r = b.r1; r <= b.r2; r++) this.rowMax.set(r, Math.max(this.rowMax.get(r) ?? 0, b.c2));
      this.maxRow = Math.max(this.maxRow, b.r2);
    });
    this.onCell = onCell;
    this.onElement = onElement;
    this.parser.on('doctype', () => fail(this.part, 'worksheet XML must not contain a DTD'));
    this.parser.on('comment', () => fail(this.part, 'XML comments are not allowed before SheetJS'));
    this.parser.on('cdata', () => fail(this.part, 'XML CDATA sections are not allowed before SheetJS'));
    this.parser.on('processinginstruction', () => fail(this.part, 'XML processing instructions are not allowed before SheetJS'));
    this.parser.on('opentag', (tag: SaxesTagNS) => this.open(tag));
    this.parser.on('text', (text: string) => { if (this.formulaDepth > 0) this.formulaLength += text.length; });
    this.parser.on('closetag', (tag: SaxesTagNS) => {
      if (this.ignored) return;
      if (tag.local === 'f' && this.formulaDepth === this.depth) this.closeFormula();
      if (tag.local === 'row' && tag.uri === this.namespace) {
        this.row = null;
        this.rowDepth = null;
      }
      this.depth--;
    });
  }

  write(bytes: Uint8Array): void {
    let value = '';
    try { value = this.decoder.decode(bytes, { stream: true }); }
    catch { fail(this.part, 'worksheet XML is not valid UTF-8'); }
    this.writeText(value);
  }

  finish(): WorksheetXmlBudget | null {
    let tail = '';
    try { tail = this.decoder.decode(); }
    catch { fail(this.part, 'worksheet XML is not valid UTF-8'); }
    this.writeText(tail);
    if (this.ignored) return null;
    if (!this.rootSeen || !this.namespace) fail(this.part, 'missing SpreadsheetML worksheet root');
    try { this.parser.close(); }
    catch (e) {
      if (e instanceof InvalidArchive || e instanceof LimitExceeded) throw e;
      fail(this.part, 'malformed worksheet XML', e instanceof Error ? e.message.split('\n')[0] : String(e));
    }
    this.onFormulaCharacters(this.sharedDependents * this.longestSharedMaster);
    let rowSlots = this.maxRow;
    for (const column of this.rowMax.values()) rowSlots += column;
    const denseSlots = Math.max(rowSlots, this.dimensionSlots);
    if (denseSlots > XLSX_PREFLIGHT_LIMITS.maxDenseSlots) {
      throw new LimitExceeded('A', 'worksheet-dense-slots', denseSlots, XLSX_PREFLIGHT_LIMITS.maxDenseSlots);
    }
    return Object.freeze({ cellElements: this.cells, denseSlots, maxRow: this.maxRow, maxColumn: this.maxColumn });
  }

  private writeText(value: string): void {
    this.refs.push(value);
    this.hyperlinks.push(value);
    for (let start = 0; start < value.length && !this.ignored;) {
      let end = Math.min(start + 8192, value.length);
      const last = value.charCodeAt(end - 1);
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end--;
      try { this.parser.write(value.slice(start, end)); }
      catch (e) {
        if (e instanceof InvalidArchive || e instanceof LimitExceeded) throw e;
        fail(this.part, 'malformed worksheet XML', e instanceof Error ? e.message.split('\n')[0] : String(e));
      }
      start = end;
    }
  }

  private addArrayScan(steps: number): void {
    this.arrayScan += steps;
    if (this.arrayScan > XLSX_PREFLIGHT_LIMITS.maxArrayFormulaScan) {
      throw new LimitExceeded('A', 'worksheet-array-formula-scan', this.arrayScan, XLSX_PREFLIGHT_LIMITS.maxArrayFormulaScan);
    }
  }

  private closeFormula(): void {
    this.formulaDepth = 0;
    if (this.formulaLength === 0) {
      this.sharedDependents++;
      return;
    }
    this.onFormulaCharacters(this.formulaLength);
    if (this.formulaShared) this.longestSharedMaster = Math.max(this.longestSharedMaster, this.formulaLength);
  }

  private open(tag: SaxesTagNS): void {
    if (!this.rootSeen) {
      this.rootSeen = true;
      if (tag.local !== 'worksheet' || !MAIN_NS.has(tag.uri)) fail(this.part, 'worksheet part has an invalid SpreadsheetML root');
      const rootAttrs = Object.values(tag.attributes).filter((a) => !a.uri.endsWith('/xmlns/'));
      if (rootAttrs.length > XLSX_PREFLIGHT_LIMITS.maxAttributesPerElement) fail(this.part, 'worksheet XML root has too many attributes');
      this.namespace = tag.uri;
      this.depth = 1;
      this.elements = 1;
      this.onElement();
      return;
    }
    if (this.ignored) return;
    this.depth++;
    this.elements++;
    this.onElement();
    if (this.depth > XLSX_PREFLIGHT_LIMITS.maxXmlDepth) fail(this.part, 'worksheet XML nesting is too deep');
    if (this.elements > XLSX_PREFLIGHT_LIMITS.maxXmlElements) fail(this.part, 'worksheet XML has too many elements');
    const attrs = Object.values(tag.attributes).filter((a) => !a.uri.endsWith('/xmlns/'));
    if (attrs.length > XLSX_PREFLIGHT_LIMITS.maxAttributesPerElement) fail(this.part, 'worksheet XML element has too many attributes');
    // Prevent a parser differential: the XML validator is namespace-aware, but SheetJS 0.20.3
    // tokenizes row/c tags by local name. A foreign-namespace row/c could otherwise evade
    // our coordinate and dense-allocation budgets while still matching SheetJS's tag tokens.
    if (WORKSHEET_STRUCTURAL_TAGS.has(tag.local) && tag.uri !== this.namespace) {
      fail(this.part, 'worksheet structural element uses a foreign namespace', tag.local);
    }
    // SheetJS collects <(prefix:)mergeCell ref="..."> by regex whatever the namespace: count and
    // validate every mergeCell element (a superset of what the regex matches).
    if (tag.local === 'f' && this.formulaDepth === 0) {
      this.formulaDepth = this.depth;
      this.formulaLength = 0;
      this.formulaShared = Object.values(tag.attributes).some((a) => a.value === 'shared');
      if (Object.values(tag.attributes).some((a) => a.value === 'array')) { this.arrayFormulas++; this.addArrayScan(1); }
    }
    if (tag.local === 'c') this.addArrayScan(this.arrayFormulas);
    if (tag.local === 'mergeCell') {
      const ref = attr(tag, 'ref');
      if (ref === undefined || excelRangeArea(ref) === null) fail(this.part, 'invalid worksheet merged-cell range', ref ?? '(missing)');
      this.onMerge();
    }
    if (tag.uri !== this.namespace) return;

    if (tag.local === 'dimension') {
      const ref = attr(tag, 'ref');
      if (ref) {
        const pieces = ref.split(':');
        if (pieces.length > 2) fail(this.part, 'invalid worksheet dimension', ref);
        const start = address(pieces[0], this.part);
        const end = address(pieces[pieces.length - 1], this.part);
        if (start.row > end.row || start.column > end.column) fail(this.part, 'reversed worksheet dimension', ref);
        this.dimensionSlots = Math.max(this.dimensionSlots, end.row * end.column);
        if (this.dimensionSlots > XLSX_PREFLIGHT_LIMITS.maxDenseSlots) {
          throw new LimitExceeded('A', 'worksheet-dense-slots', this.dimensionSlots, XLSX_PREFLIGHT_LIMITS.maxDenseSlots);
        }
      }
      return;
    }
    if (tag.local === 'row') {
      if (this.row !== null) fail(this.part, 'nested worksheet row element');
      const raw = attr(tag, 'r');
      const row = raw === undefined ? this.maxRow + 1 : Number(raw);
      if (!Number.isSafeInteger(row) || row < 1 || row > XLSX_PREFLIGHT_LIMITS.maxWorksheetRowIndex) {
        throw new LimitExceeded('A', 'worksheet-row-index', Number.isFinite(row) ? row : Number.MAX_SAFE_INTEGER, XLSX_PREFLIGHT_LIMITS.maxWorksheetRowIndex);
      }
      this.row = row;
      this.rowDepth = this.depth;
      this.nextColumn = 1;
      this.maxRow = Math.max(this.maxRow, row);
      return;
    }
    if (tag.local !== 'c') return;
    if (this.row === null || this.rowDepth !== this.depth - 1) fail(this.part, 'worksheet cell is not inside a row');

    const raw = attr(tag, 'r');
    const row = this.row as number;
    let column: number;
    if (raw === undefined) {
      column = this.nextColumn++;
    } else {
      const parsed = address(raw, this.part);
      if (parsed.row !== row) fail(this.part, 'cell row does not match its containing row', raw);
      column = parsed.column;
      this.nextColumn = column + 1;
    }
    if (column > XLSX_PREFLIGHT_LIMITS.maxColumns) {
      throw new LimitExceeded('A', 'worksheet-column-index', column, XLSX_PREFLIGHT_LIMITS.maxColumns);
    }
    const key = row + ':' + column;
    if (this.seen.has(key)) fail(this.part, 'duplicate worksheet cell reference', raw ?? key);
    this.seen.add(key);
    this.cells++;
    this.onCell();
    this.maxRow = Math.max(this.maxRow, row);
    this.maxColumn = Math.max(this.maxColumn, column);
    this.rowMax.set(row, Math.max(this.rowMax.get(row) ?? 0, column));
  }
}

export class WorkbookXmlBudget {
  private totalXmlBytes = 0;
  private totalCellElements = 0;
  private totalXmlElements = 0;
  private totalDenseSlots = 0;
  private totalHyperlinkCells = 0;
  private totalMergeRanges = 0;
  private totalFormulaCharacters = 0;
  private readonly sheets = new Map<string, WorksheetXmlBudget>();
  private readonly scanned = new Set<string>();
  private readonly opaque = new Set<string>();
  private readonly rels = new Map<string, readonly ScannedRelationship[]>();
  private readonly refIds = new Map<string, ReadonlySet<string>>();
  private readonly stubSlots = new Map<string, number>();
  private readonly unparsed = new Map<string, InvalidArchive>();

  private accountXmlElement(): void {
    this.totalXmlElements++;
    if (this.totalXmlElements > XLSX_PREFLIGHT_LIMITS.maxTotalXmlElements) {
      throw new LimitExceeded('A', 'total-xml-elements', this.totalXmlElements, XLSX_PREFLIGHT_LIMITS.maxTotalXmlElements);
    }
  }

  begin(part: string, declaredBytes: number): PartScanner | null {
    // Scan by default: only an explicit opaque-media extension is exempt (see OPAQUE_PART_EXTENSIONS).
    if (isOpaquePart(part)) { this.opaque.add(part); return null; }
    this.scanned.add(part);
    const pathParts = part.split('/');
    const isWorksheet = pathParts.length === 3 && pathParts[0] === 'xl' && pathParts[1] === 'worksheets' && pathParts[2].endsWith('.xml');
    if (declaredBytes > XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes) {
      throw new LimitExceeded('A', 'xml-part-size', declaredBytes, XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes);
    }
    this.totalXmlBytes += declaredBytes;
    if (this.totalXmlBytes > XLSX_PREFLIGHT_LIMITS.maxTotalXmlBytes) {
      throw new LimitExceeded('A', 'total-xml-size', this.totalXmlBytes, XLSX_PREFLIGHT_LIMITS.maxTotalXmlBytes);
    }
    if (!isWorksheet) {
      const ext = partExtension(part);
      const knownXml = ext === 'xml' || ext === 'rels' || ext === 'vml';
      return new PackageXmlScanner(part, () => this.accountXmlElement(), !knownXml);
    }
    return new WorksheetScanner(part, () => {
      this.totalCellElements++;
      if (this.totalCellElements > XLSX_PREFLIGHT_LIMITS.maxCellElements) {
        throw new LimitExceeded('A', 'worksheet-cell-elements', this.totalCellElements, XLSX_PREFLIGHT_LIMITS.maxCellElements);
      }
    }, () => this.accountXmlElement(), () => {
      this.totalMergeRanges++;
      if (this.totalMergeRanges > XLSX_PREFLIGHT_LIMITS.maxMergeRanges) {
        throw new LimitExceeded('A', 'worksheet-merge-ranges', this.totalMergeRanges, XLSX_PREFLIGHT_LIMITS.maxMergeRanges);
      }
    }, (cells) => {
      this.totalHyperlinkCells += cells;
      if (this.totalHyperlinkCells > XLSX_PREFLIGHT_LIMITS.maxHyperlinkCells) {
        throw new LimitExceeded('A', 'worksheet-hyperlink-cells', this.totalHyperlinkCells, XLSX_PREFLIGHT_LIMITS.maxHyperlinkCells);
      }
    }, (characters) => {
      this.totalFormulaCharacters += characters;
      if (this.totalFormulaCharacters > FILE_LIMITS.maxFormulaCharacters) {
        throw new LimitExceeded('A', 'formula-characters', this.totalFormulaCharacters, FILE_LIMITS.maxFormulaCharacters);
      }
    });
  }

  finish(part: string, scanner: PartScanner | null): void {
    if (!scanner) return;
    const result = scanner.finish();
    const scannerWithRefs = scanner as PartScanner & { refs?: ReferenceIdCollector; stubs?: CellStubCollector; relationships?: ScannedRelationship[] | null; failure?: InvalidArchive | null };
    if (scannerWithRefs.failure) { this.scanned.delete(part); this.unparsed.set(part, scannerWithRefs.failure); return; }
    if (scannerWithRefs.refs && scannerWithRefs.refs.ids.size > 0) this.refIds.set(part, scannerWithRefs.refs.ids);
    if (scannerWithRefs.stubs && scannerWithRefs.stubs.denseSlots > 0) this.stubSlots.set(part, scannerWithRefs.stubs.denseSlots);
    if (scannerWithRefs.relationships) this.rels.set(part, scannerWithRefs.relationships);
    if (!result) return;
    this.totalDenseSlots += result.denseSlots;
    if (this.totalDenseSlots > XLSX_PREFLIGHT_LIMITS.maxDenseSlots) {
      throw new LimitExceeded('A', 'worksheet-dense-slots', this.totalDenseSlots, XLSX_PREFLIGHT_LIMITS.maxDenseSlots);
    }
    this.sheets.set(part, result);
  }

  get worksheetBudgets(): ReadonlyMap<string, WorksheetXmlBudget> {
    return this.sheets;
  }

  /** What the strict XML scan saw: the input to packageParts.ts. */
  get packageScan(): PackageScan {
    return Object.freeze({
      scanned: this.scanned, opaque: this.opaque, unparsed: this.unparsed, relationships: this.rels, referenceIds: this.refIds,
      cellStubSlots: this.stubSlots, worksheetDenseSlots: this.totalDenseSlots,
    });
  }
}

export interface PackageScan {
  /** Normalized names of parts that passed the strict XML scan. */
  readonly scanned: ReadonlySet<string>;
  /** Normalized names of opaque media/binary parts (not XML-scanned). */
  readonly opaque: ReadonlySet<string>;
  /** Unrecognized-extension parts that are not well-formed XML, with the scan error (resolved by content type later). */
  readonly unparsed: ReadonlyMap<string, InvalidArchive>;
  /** Relationships collected from every scanned .rels part, keyed by the .rels part name. */
  readonly relationships: ReadonlyMap<string, readonly ScannedRelationship[]>;
  /** Drawing relationship ids SheetJS may select by raw-text regex, keyed by scanned part name. */
  readonly referenceIds: ReadonlyMap<string, ReadonlySet<string>>;
  /** Dense-slot footprint of the comment / drawing-anchor addresses in each scanned part that has any. */
  readonly cellStubSlots: ReadonlyMap<string, number>;
  /** Dense slots of all worksheets' own cells (the budget those footprints are added to). */
  readonly worksheetDenseSlots: number;
}
