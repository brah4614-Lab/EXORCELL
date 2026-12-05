// RFC 4180 CSV parsing for source comparison. Limits are enforced while fields are parsed.
export const CSV_MAX_BYTES = 50 * 1024 * 1024;
export const CSV_MAX_ROWS = 250_000;
export const CSV_MAX_COLUMNS = 256;
export const CSV_MAX_CELLS = 2_000_000;
export const CSV_MAX_FIELD_CHARS = 1024 * 1024;

export function validateCsvByteLength(byteLength: number): void {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > CSV_MAX_BYTES) {
    throw new CsvError('The source CSV exceeds the 50 MB file-size limit.', undefined, 'csv-size');
  }
}

/** Decode untrusted UTF-8 bytes only after enforcing the byte limit. */
export function decodeCsvBytes(bytes: Uint8Array): string {
  validateCsvByteLength(bytes.byteLength);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new CsvError('The source CSV must be valid UTF-8.', undefined, 'csv-encoding');
  }
}

export class CsvError extends Error {
  readonly row?: number;
  readonly limit?: string;
  constructor(message: string, row?: number, limit?: string) {
    super(message);
    this.row = row;
    this.limit = limit;
  }
}

/** Counts UTF-8 bytes without allocating a second full-size Uint8Array. */
function exceedsUtf8Limit(text: string): boolean {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c <= 0x7f) bytes++;
    else if (c <= 0x7ff) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; i++; }
      else bytes += 3;
    } else bytes += 3;
    if (bytes > CSV_MAX_BYTES) return true;
  }
  return false;
}

/**
 * Parses CSV text into rows of fields. Blank lines are skipped. Throws CsvError.
 *
 * Fields are taken as slices of `text` (quoted fields: the slices between escaped quotes, joined
 * once) instead of being grown one character at a time. Character-by-character `+=` produced
 * V8 cons-string chains whose memory far exceeded the text: a 50 MB CSV peaked at +730 MiB
 * (2M short fields) to +1.6 GiB (1 MiB fields) in Node. The accepted language, limits, error
 * messages and reported line numbers are unchanged (tests/io/sourceCsvEquivalence.test.ts).
 */
export function parseCsv(text: string): string[][] {
  if (exceedsUtf8Limit(text)) {
    throw new CsvError('The source CSV exceeds the 50 MB file-size limit.', undefined, 'csv-size');
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let parts: string[] = []; // completed pieces of the current field
  let segStart = -1; // start of the open piece in `text`, or -1
  let fieldLength = 0; // characters in the current field so far
  let inQuotes = false;
  let quotedField = false;
  let line = 1;
  let cells = 0;
  let totalFieldChars = 0;

  const grow = (n: number) => {
    fieldLength += n;
    if (fieldLength > CSV_MAX_FIELD_CHARS) {
      throw new CsvError('A CSV field exceeds the 1 MiB field-size limit.', line, 'csv-field-size');
    }
  };
  const closePiece = (end: number) => {
    if (segStart >= 0 && end > segStart) parts.push(text.slice(segStart, end));
    segStart = -1;
  };
  const endField = (end: number) => {
    closePiece(end);
    if (row.length >= CSV_MAX_COLUMNS) {
      throw new CsvError('The source CSV exceeds the 256-column limit.', line, 'csv-columns');
    }
    if (++cells > CSV_MAX_CELLS) {
      throw new CsvError('The source CSV exceeds the 2,000,000-cell limit.', line, 'csv-cells');
    }
    totalFieldChars += fieldLength;
    if (totalFieldChars > CSV_MAX_BYTES) {
      throw new CsvError('The source CSV exceeds the total field-content limit.', line, 'csv-field-content');
    }
    row.push(parts.length === 0 ? '' : parts.length === 1 ? parts[0] : parts.join(''));
    parts = [];
    fieldLength = 0;
    quotedField = false;
  };
  const endRow = (end: number) => {
    endField(end);
    if (!(row.length === 1 && row[0] === '')) {
      rows.push(row);
      if (rows.length > CSV_MAX_ROWS) {
        throw new CsvError('The source CSV exceeds the 250,000-row limit.', line, 'csv-rows');
      }
    }
    row = [];
  };

  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inQuotes) {
      if (c === 0x22) {
        if (text.charCodeAt(i + 1) === 0x22) {
          // Escaped quote: keep this quote as the last character of the piece, skip the second one.
          if (segStart < 0) segStart = i;
          grow(1);
          closePiece(i + 1);
          i++;
        } else {
          closePiece(i);
          inQuotes = false;
        }
      } else {
        if (c === 0x0a) line++;
        if (segStart < 0) segStart = i;
        grow(1);
      }
      continue;
    }
    if (c === 0x22) {
      if (fieldLength !== 0 || quotedField) throw new CsvError(`Unexpected quote inside an unquoted field on line ${line}.`, line);
      inQuotes = true;
      quotedField = true;
    } else if (c === 0x2c) {
      endField(i);
    } else if (c === 0x0a || c === 0x0d) {
      const end = i;
      if (c === 0x0d && text.charCodeAt(i + 1) === 0x0a) i++;
      endRow(end);
      line++;
    } else {
      if (quotedField) throw new CsvError(`Characters after a closing quote on line ${line}.`, line);
      if (segStart < 0) segStart = i;
      grow(1);
    }
  }
  if (inQuotes) throw new CsvError(`Unterminated quoted field starting before line ${line}.`, line);
  closePiece(i);
  if (fieldLength !== 0 || row.length > 0 || quotedField) endRow(i);
  return rows;
}
