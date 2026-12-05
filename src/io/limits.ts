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
});

export type LimitName =
  | 'file-size' | 'zip-entries' | 'central-directory-size' | 'entry-declared-size' | 'total-declared-size'
  | 'entry-actual-size' | 'total-actual-size' | 'worksheet-parts' | 'sheets' | 'non-empty-cells'
  | 'xml-part-size' | 'total-xml-size' | 'total-xml-elements' | 'worksheet-cell-elements' | 'worksheet-row-index'
  | 'biff-records' | 'biff-cell-records' | 'biff-dense-slots' | 'biff-shared-strings'
  | 'worksheet-column-index' | 'worksheet-dense-slots';

const LABELS: Record<LimitName, string> = {
  'file-size': 'file size (25 MB)',
  'zip-entries': 'number of ZIP entries (10,000)',
  'central-directory-size': 'ZIP central directory size (10 MB)',
  'entry-declared-size': 'declared uncompressed size of one ZIP entry (200 MB)',
  'total-declared-size': 'total declared uncompressed size (200 MB)',
  'entry-actual-size': 'decompressed size of one ZIP entry (200 MB)',
  'total-actual-size': 'total decompressed size (200 MB)',
  'worksheet-parts': 'number of worksheet parts (50)',
  sheets: 'number of sheets (50)',
  'non-empty-cells': 'number of non-empty cells (2,000,000)',
  'xml-part-size': 'one OOXML part size (8 MiB)',
  'total-xml-size': 'total OOXML part size (32 MiB)',
  'total-xml-elements': 'total OOXML XML elements (1,000,000)',
  'biff-records': 'BIFF records (1,000,000)',
  'biff-cell-records': 'BIFF worksheet cell records (200,000)',
  'biff-dense-slots': 'BIFF worksheet dense allocation footprint (1,000,000 slots)',
  'biff-shared-strings': 'BIFF shared strings (100,000)',
  'worksheet-cell-elements': 'preflight worksheet cell elements (100,000)',
  'worksheet-row-index': 'worksheet row index (100,000)',
  'worksheet-column-index': 'worksheet column index (16,384)',
  'worksheet-dense-slots': 'worksheet dense allocation footprint (1,000,000 slots)',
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
