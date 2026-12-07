// Staged file limits (tech.md) and the typed errors that stop an import.
export const FILE_LIMITS = Object.freeze({
  maxFileBytes: 25 * 1024 * 1024,
  maxEntries: 10_000,
  maxCentralDirectoryBytes: 10 * 1024 * 1024,
  maxEntryUncompressedBytes: 200 * 1024 * 1024,
  maxTotalUncompressedBytes: 200 * 1024 * 1024,
  maxWorksheetParts: 50,
  maxSheets: 50,
  maxNonEmptyCells: 2_000_000,
  /**
   * Formula text, in characters, summed over the workbook after SheetJS (Stage B) and estimated
   * before it (Stage A, including shared-formula expansion). The workbook model parses and keeps
   * every formula: measured at ~85-135 bytes per character plus ~1 KB per formula cell (Node).
   */
  maxFormulaCharacters: 4_000_000,
});

/**
 * Pre-SheetJS XLSX package budgets (enforced in sheetBudget.ts). Kept here, with the BIFF budgets
 * below, so the enforced numbers and the user-facing limit labels share one source of truth.
 */
export const XLSX_PREFLIGHT_LIMITS = Object.freeze({
  maxXmlPartBytes: 8 * 1024 * 1024,
  maxTotalXmlBytes: 32 * 1024 * 1024,
  maxCellElements: 100_000,
  maxWorksheetRowIndex: 100_000,
  maxColumns: 16_384,
  maxDenseSlots: 1_000_000,
  maxXmlDepth: 64,
  maxXmlElements: 600_000,
  maxTotalXmlElements: 1_000_000,
  maxAttributesPerElement: 64,
  /** Cells covered by worksheet hyperlink ranges, summed over the workbook (SheetJS allocates one cell object per covered cell). */
  maxHyperlinkCells: 100_000,
  /** Worksheet mergeCell ranges, summed over the workbook (one !merges range object each in SheetJS). */
  maxMergeRanges: 100_000,
  /** Array-formula ranges x cells per worksheet: SheetJS scans every recorded array range for every cell. */
  maxArrayFormulaScan: 25_000_000,
  /** Person records materialized from the workbook's threaded-comment people part. */
  maxPeopleRecords: 10_000,
});

/** Pre-SheetJS BIFF (legacy XLS) budgets, enforced in biff.ts and calibrated in docs/k5-security-evidence.md. */
/** Resource bound for the OLE CompObj metadata stream that SheetJS parses as length-prefixed strings. */
export const CFB_PREFLIGHT_LIMITS = Object.freeze({
  maxCompObjStreamBytes: 1024 * 1024,
});

export const BIFF_PREFLIGHT_LIMITS = Object.freeze({
  maxRecords: 350_000,
  maxCells: 262_144,
  maxDenseSlots: 335_536,
  maxSharedStrings: 100_000,
  /** Cells covered by HLINK / HLinkTooltip ranges, summed over the workbook (SheetJS visits every one). */
  maxHyperlinkCells: 100_000,
  /** MERGEDCELLS ranges, summed over the workbook. */
  maxMergeRanges: 100_000,
  /** ARRAY records x FORMULA records in one substream (SheetJS scans every array per formula cell). */
  maxArrayFormulaScan: 25_000_000,
  /** PtgExtraArray scalar values materialized across BIFF8 formula records. */
  maxArrayConstantElements: 262_144,
  /** XTI entries stored from EXTERNSHEET records (one object per entry in SheetJS). */
  maxExternalSheetRefs: 100_000,
  /** XFExt BIFF records; SheetJS creates one extension array for each parsed record. */
  maxXfExtRecords: 50_000,
  /** Extension-property entries materialized by XFExt records. */
  maxXfExtProperties: 100_000,
  /** PtgExtraMem Ref8U range objects materialized across BIFF8 formula records. */
  maxExtraMemoryRanges: 100_000,
  /** FORMULA/ARRAY/SHRFMLA token bytes SheetJS stringifies, with each shared formula counted once per dependent cell. */
  maxFormulaBytes: 8_000_000,
  /**
   * Bytes SheetJS merges into one record from following CONTINUE records (slurp copies them into one
   * buffer; ~15-25x the bytes in Node). Real-world maxima in a 418-file XLS corpus: 2.4 MB in the globals
   * (MsoDrawingGroup pictures), 60 KB in a sheet (TXO).
   */
  maxContinueRunBytesGlobals: 8 * 1024 * 1024,
  maxContinueRunBytesSheet: 1024 * 1024,
});

const n = (v: number): string => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const mib = (v: number): string => `${v / (1024 * 1024)} MiB`;
const mb = (v: number): string => `${v / (1024 * 1024)} MB`;

export type LimitName =
  | 'file-size' | 'zip-entries' | 'central-directory-size' | 'entry-declared-size' | 'total-declared-size'
  | 'entry-actual-size' | 'total-actual-size' | 'worksheet-parts' | 'sheets' | 'non-empty-cells'
  | 'xml-part-size' | 'total-xml-size' | 'total-xml-elements' | 'worksheet-cell-elements' | 'worksheet-row-index'
  | 'biff-records' | 'biff-cell-records' | 'biff-dense-slots' | 'biff-shared-strings'
  | 'worksheet-column-index' | 'worksheet-dense-slots' | 'worksheet-hyperlink-cells' | 'worksheet-merge-ranges'
  | 'xml-people-records' | 'biff-external-sheet-refs' | 'biff-xfext-records' | 'biff-xfext-properties' | 'cfb-compobj-stream' | 'biff-hyperlink-cells' | 'biff-merge-ranges' | 'biff-array-formula-scan' | 'biff-formula-bytes'
  | 'biff-array-constant-elements' | 'biff-extra-memory-ranges'
  | 'formula-characters' | 'biff-continue-run' | 'worksheet-array-formula-scan';

const LABELS: Record<LimitName, string> = {
  'file-size': `file size (${mb(FILE_LIMITS.maxFileBytes)})`,
  'zip-entries': `number of ZIP entries (${n(FILE_LIMITS.maxEntries)})`,
  'central-directory-size': `ZIP central directory size (${mb(FILE_LIMITS.maxCentralDirectoryBytes)})`,
  'entry-declared-size': `declared uncompressed size of one ZIP entry (${mb(FILE_LIMITS.maxEntryUncompressedBytes)})`,
  'total-declared-size': `total declared uncompressed size (${mb(FILE_LIMITS.maxTotalUncompressedBytes)})`,
  'entry-actual-size': `decompressed size of one ZIP entry (${mb(FILE_LIMITS.maxEntryUncompressedBytes)})`,
  'total-actual-size': `total decompressed size (${mb(FILE_LIMITS.maxTotalUncompressedBytes)})`,
  'worksheet-parts': `number of worksheet parts (${n(FILE_LIMITS.maxWorksheetParts)})`,
  sheets: `number of sheets (${n(FILE_LIMITS.maxSheets)})`,
  'non-empty-cells': `number of non-empty cells (${n(FILE_LIMITS.maxNonEmptyCells)})`,
  'xml-part-size': `one OOXML part size (${mib(XLSX_PREFLIGHT_LIMITS.maxXmlPartBytes)})`,
  'total-xml-size': `total OOXML part size (${mib(XLSX_PREFLIGHT_LIMITS.maxTotalXmlBytes)})`,
  'total-xml-elements': `total OOXML XML elements (${n(XLSX_PREFLIGHT_LIMITS.maxTotalXmlElements)})`,
  'xml-people-records': `OOXML threaded-comment people records (${n(XLSX_PREFLIGHT_LIMITS.maxPeopleRecords)})`,
  'biff-external-sheet-refs': `BIFF EXTERNSHEET references (${n(BIFF_PREFLIGHT_LIMITS.maxExternalSheetRefs)})`,
  'biff-xfext-records': `BIFF XFExt records (${n(BIFF_PREFLIGHT_LIMITS.maxXfExtRecords)})`,
  'biff-xfext-properties': `BIFF XFExt extension properties (${n(BIFF_PREFLIGHT_LIMITS.maxXfExtProperties)})`,
  'cfb-compobj-stream': `OLE CompObj stream size (${mib(CFB_PREFLIGHT_LIMITS.maxCompObjStreamBytes)})`,
  'biff-records': `BIFF records (${n(BIFF_PREFLIGHT_LIMITS.maxRecords)})`,
  'biff-cell-records': `BIFF worksheet cell records (${n(BIFF_PREFLIGHT_LIMITS.maxCells)})`,
  'biff-dense-slots': `BIFF worksheet dense allocation footprint (${n(BIFF_PREFLIGHT_LIMITS.maxDenseSlots)} slots)`,
  'biff-shared-strings': `BIFF shared strings (${n(BIFF_PREFLIGHT_LIMITS.maxSharedStrings)})`,
  'biff-hyperlink-cells': `cells covered by BIFF hyperlinks (${n(BIFF_PREFLIGHT_LIMITS.maxHyperlinkCells)})`,
  'biff-merge-ranges': `BIFF merged-cell ranges (${n(BIFF_PREFLIGHT_LIMITS.maxMergeRanges)})`,
  'biff-array-formula-scan': `BIFF array-formula x formula-cell work (${n(BIFF_PREFLIGHT_LIMITS.maxArrayFormulaScan)})`,
  'biff-array-constant-elements': `BIFF array-constant elements materialized by PtgExtraArray (${n(BIFF_PREFLIGHT_LIMITS.maxArrayConstantElements)})`,
  'biff-extra-memory-ranges': `BIFF PtgExtraMem ranges materialized (${n(BIFF_PREFLIGHT_LIMITS.maxExtraMemoryRanges)})`,
  'biff-formula-bytes': `BIFF formula token bytes including shared-formula expansion (${n(BIFF_PREFLIGHT_LIMITS.maxFormulaBytes)})`,
  'formula-characters': `formula text (${n(FILE_LIMITS.maxFormulaCharacters)} characters)`,
  'biff-continue-run': `BIFF CONTINUE run (${mib(BIFF_PREFLIGHT_LIMITS.maxContinueRunBytesSheet)} in a sheet, ${mib(BIFF_PREFLIGHT_LIMITS.maxContinueRunBytesGlobals)} in the workbook globals)`,
  'worksheet-cell-elements': `preflight worksheet cell elements (${n(XLSX_PREFLIGHT_LIMITS.maxCellElements)})`,
  'worksheet-row-index': `worksheet row index (${n(XLSX_PREFLIGHT_LIMITS.maxWorksheetRowIndex)})`,
  'worksheet-column-index': `worksheet column index (${n(XLSX_PREFLIGHT_LIMITS.maxColumns)})`,
  'worksheet-dense-slots': `worksheet dense allocation footprint (${n(XLSX_PREFLIGHT_LIMITS.maxDenseSlots)} slots)`,
  'worksheet-hyperlink-cells': `cells covered by worksheet hyperlinks (${n(XLSX_PREFLIGHT_LIMITS.maxHyperlinkCells)})`,
  'worksheet-merge-ranges': `worksheet merged-cell ranges (${n(XLSX_PREFLIGHT_LIMITS.maxMergeRanges)})`,
  'worksheet-array-formula-scan': `worksheet array-formula x cell work (${n(XLSX_PREFLIGHT_LIMITS.maxArrayFormulaScan)})`,
};

/** A file limit was exceeded: the import stops and no partial model or finding is kept. */
export class LimitExceeded extends Error {
  readonly kind = 'limit-exceeded';
  readonly stage: 'A' | 'B';
  readonly limit: LimitName;
  readonly value: number;
  readonly max: number;
  constructor(stage: 'A' | 'B', limit: LimitName, value: number, max: number) {
    super(`This file exceeds the ${LABELS[limit]} limit, so it was not analyzed.`);
    this.stage = stage;
    this.limit = limit;
    this.value = value;
    this.max = max;
  }
}

/** The archive is structurally invalid or unsafe (rejected before SheetJS). */
export class InvalidArchive extends Error {
  readonly kind = 'invalid-archive';
  readonly reason: string;
  constructor(reason: string, detail?: string) {
    super(`This file is not a valid, safe workbook archive (${reason}${detail ? `: ${detail}` : ''}), so it was not analyzed.`);
    this.reason = reason;
  }
}

/** The caller aborted the import (e.g. on cancellation). Never a statement about the file's validity. */
export class ImportCancelled extends Error {
  readonly kind = 'cancelled';
  constructor() {
    super('The import was cancelled.');
  }
}

/** Not an Excel workbook (generic ZIP/CFB, other formats). */
export class UnsupportedFile extends Error {
  readonly kind = 'unsupported-file';
}

/** SheetJS could not parse a file that passed Stage A. */
export class ParseFailure extends Error {
  readonly kind = 'parse-failure';
}

export type ImportError = LimitExceeded | InvalidArchive | UnsupportedFile | ParseFailure | ImportCancelled;

export function isImportError(e: unknown): e is ImportError {
  return e instanceof LimitExceeded || e instanceof InvalidArchive || e instanceof UnsupportedFile || e instanceof ParseFailure || e instanceof ImportCancelled;
}
