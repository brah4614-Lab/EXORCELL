// RFC 4180 CSV parsing for the truncation comparison, with the staged CSV limits.
export const CSV_MAX_BYTES = 50 * 1024 * 1024;
export const CSV_MAX_ROWS = 2_000_000;

export class CsvError extends Error {
  readonly row?: number;
  readonly limit?: string;
  constructor(message: string, row?: number, limit?: string) {
    super(message);
    this.row = row;
    this.limit = limit;
  }
}

/** Parses CSV text into rows of fields. Blank lines are skipped. Throws CsvError. */
export function parseCsv(text: string): string[][] {
  if (new TextEncoder().encode(text).length > CSV_MAX_BYTES) {
    throw new CsvError('The source CSV exceeds the 50 MB file-size limit.', undefined, 'csv-size');
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let quotedField = false;
  let line = 1;
  const endField = () => { row.push(field); field = ''; quotedField = false; };
  const endRow = () => {
    endField();
    if (!(row.length === 1 && row[0] === '')) {
      rows.push(row);
      if (rows.length > CSV_MAX_ROWS) throw new CsvError('The source CSV exceeds the 2,000,000-row limit.', line, 'csv-rows');
    }
    row = [];
  };
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else {
        if (ch === '\n') line++;
        field += ch;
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
      field += ch;
    }
  }
  if (inQuotes) throw new CsvError(`Unterminated quoted field starting before line ${line}.`, line);
  if (field !== '' || row.length > 0 || quotedField) endRow();
  return rows;
}
