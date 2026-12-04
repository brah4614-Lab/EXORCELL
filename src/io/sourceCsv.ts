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

/** Parses CSV text into rows of fields. Blank lines are skipped. Throws CsvError. */
export function parseCsv(text: string): string[][] {
  if (exceedsUtf8Limit(text)) {
    throw new CsvError('The source CSV exceeds the 50 MB file-size limit.', undefined, 'csv-size');
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let quotedField = false;
  let line = 1;
  let cells = 0;
  let totalFieldChars = 0;

  const append = (ch: string) => {
    field += ch;
    if (field.length > CSV_MAX_FIELD_CHARS) {
      throw new CsvError('A CSV field exceeds the 1 MiB field-size limit.', line, 'csv-field-size');
    }
  };
  const endField = () => {
    if (row.length >= CSV_MAX_COLUMNS) {
      throw new CsvError('The source CSV exceeds the 256-column limit.', line, 'csv-columns');
    }
    if (++cells > CSV_MAX_CELLS) {
      throw new CsvError('The source CSV exceeds the 2,000,000-cell limit.', line, 'csv-cells');
    }
    totalFieldChars += field.length;
    if (totalFieldChars > CSV_MAX_BYTES) {
      throw new CsvError('The source CSV exceeds the total field-content limit.', line, 'csv-field-content');
    }
    row.push(field);
    field = '';
    quotedField = false;
  };
  const endRow = () => {
    endField();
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
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { append('"'); i++; } else inQuotes = false;
      } else {
        if (ch === '\n') line++;
        append(ch);
      }
      continue;
    }
    if (ch === '"') {
      if (field !== '' || quotedField) throw new CsvError(`Unexpected quote inside an unquoted field on line ${line}.`, line);
      inQuotes = true;
      quotedField = true;
    } else if (ch === ',') {
      endField();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
      line++;
    } else {
      if (quotedField) throw new CsvError(`Characters after a closing quote on line ${line}.`, line);
      append(ch);
    }
  }
  if (inQuotes) throw new CsvError(`Unterminated quoted field starting before line ${line}.`, line);
  if (field !== '' || row.length > 0 || quotedField) endRow();
  return rows;
}
