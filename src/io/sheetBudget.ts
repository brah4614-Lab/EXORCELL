import { SaxesParser, type SaxesTagNS } from 'saxes';
import { InvalidArchive, LimitExceeded } from './limits.ts';
import { NS } from './ooxml.ts';

const MAIN_NS = new Set([NS.mainTransitional, NS.mainStrict]);

export const XLSX_PREFLIGHT_LIMITS = Object.freeze({
  maxXmlPartBytes: 8 * 1024 * 1024,
  maxTotalXmlBytes: 32 * 1024 * 1024,
  maxCellElements: 100_000,
  maxWorksheetRowIndex: 100_000,
  maxColumns: 16_384,
  maxDenseSlots: 1_000_000,
  maxXmlDepth: 64,
  maxXmlElements: 600_000,
  maxAttributesPerElement: 64,
});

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

  constructor(part: string, onCell: () => void) {
    this.part = part;
    this.onCell = onCell;
    this.parser.on('doctype', () => fail(this.part, 'worksheet XML must not contain a DTD'));
    this.parser.on('opentag', (tag: SaxesTagNS) => this.open(tag));
    this.parser.on('closetag', (tag: SaxesTagNS) => {
      if (this.ignored) return;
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
    let rowSlots = this.maxRow;
    for (const column of this.rowMax.values()) rowSlots += column;
    const denseSlots = Math.max(rowSlots, this.dimensionSlots);
    if (denseSlots > XLSX_PREFLIGHT_LIMITS.maxDenseSlots) {
      throw new LimitExceeded('A', 'worksheet-dense-slots', denseSlots, XLSX_PREFLIGHT_LIMITS.maxDenseSlots);
    }
    return Object.freeze({ cellElements: this.cells, denseSlots, maxRow: this.maxRow, maxColumn: this.maxColumn });
  }

  private writeText(value: string): void {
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

  private open(tag: SaxesTagNS): void {
    if (!this.rootSeen) {
      this.rootSeen = true;
      if (tag.local !== 'worksheet' || !MAIN_NS.has(tag.uri)) { this.ignored = true; return; }
      this.namespace = tag.uri;
      this.depth = 1;
      this.elements = 1;
      return;
    }
    if (this.ignored) return;
    this.depth++;
    this.elements++;
    if (this.depth > XLSX_PREFLIGHT_LIMITS.maxXmlDepth) fail(this.part, 'worksheet XML nesting is too deep');
    if (this.elements > XLSX_PREFLIGHT_LIMITS.maxXmlElements) fail(this.part, 'worksheet XML has too many elements');
    const attrs = Object.values(tag.attributes).filter((a) => !a.uri.endsWith('/xmlns/'));
    if (attrs.length > XLSX_PREFLIGHT_LIMITS.maxAttributesPerElement) fail(this.part, 'worksheet XML element has too many attributes');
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
  private totalDenseSlots = 0;
  private readonly sheets = new Map<string, WorksheetXmlBudget>();

  begin(part: string, declaredBytes: number): WorksheetScanner | null {
    if (!part.endsWith('.xml')) return null;
    const pathParts = part.split('/');
    const isWorksheet = pathParts.length === 3 && pathParts[0] === 'xl' && pathParts[1] === 'worksheets' && pathParts[2].endsWith('.xml');
    const boundedXmlPart = isWorksheet || part === 'xl/sharedstrings.xml' || part === 'xl/styles.xml';
    if (!boundedXmlPart) return null;
    if (declaredBytes > XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes) {
      throw new LimitExceeded('A', 'xml-part-size', declaredBytes, XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes);
    }
    this.totalXmlBytes += declaredBytes;
    if (this.totalXmlBytes > XLSX_PREFLIGHT_LIMITS.maxTotalXmlBytes) {
      throw new LimitExceeded('A', 'total-xml-size', this.totalXmlBytes, XLSX_PREFLIGHT_LIMITS.maxTotalXmlBytes);
    }
    return isWorksheet ? new WorksheetScanner(part, () => {
      this.totalCellElements++;
      if (this.totalCellElements > XLSX_PREFLIGHT_LIMITS.maxCellElements) {
        throw new LimitExceeded('A', 'worksheet-cell-elements', this.totalCellElements, XLSX_PREFLIGHT_LIMITS.maxCellElements);
      }
    }) : null;
  }

  finish(part: string, scanner: WorksheetScanner | null): void {
    if (!scanner) return;
    const result = scanner.finish();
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
}
