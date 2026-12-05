// Equivalence of the slicing CSV parser with the previous character-by-character parser (kept
// verbatim below as the oracle, minus its byte-length precheck, which is unchanged in production).
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { CSV_MAX_CELLS, CSV_MAX_COLUMNS, CSV_MAX_FIELD_CHARS, CSV_MAX_ROWS, CSV_MAX_BYTES, CsvError, parseCsv } from '../../src/io/sourceCsv.ts';

/** Parses CSV text into rows of fields. Blank lines are skipped. Throws CsvError. */
function referenceParseCsv(text: string): string[][] {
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

function outcome(f: () => string[][]): unknown {
  try { return { rows: f() }; } catch (e) {
    if (e instanceof CsvError) return { error: e.message, row: e.row, limit: e.limit };
    throw e;
  }
}

describe('parseCsv (slicing) is equivalent to the reference parser', () => {
  it('on random CSV-like text', () => {
    const alphabet = fc.constantFrom('a', 'b', ',', '"', '""', '\n', '\r', '\r\n', '\uFEFF', 'é', '\u{1F600}', ' ');
    fc.assert(fc.property(fc.array(alphabet, { maxLength: 60 }), (pieces) => {
      const text = pieces.join('');
      expect(outcome(() => parseCsv(text))).toEqual(outcome(() => referenceParseCsv(text)));
    }), { numRuns: 5000 });
  });

  it('on limit and error boundaries', () => {
    const cases = [
      'x'.repeat(CSV_MAX_FIELD_CHARS), 'x'.repeat(CSV_MAX_FIELD_CHARS + 1),
      '"' + 'x'.repeat(CSV_MAX_FIELD_CHARS) + '"', '"' + 'x\n'.repeat(CSV_MAX_FIELD_CHARS / 2) + 'y"',
      '"' + '""'.repeat(CSV_MAX_FIELD_CHARS) + '"', '"' + '""'.repeat(CSV_MAX_FIELD_CHARS + 1) + '"',
      Array.from({ length: CSV_MAX_COLUMNS + 1 }, () => 'x').join(','),
      Array.from({ length: CSV_MAX_ROWS + 1 }, () => 'x').join('\n'),
      Array.from({ length: CSV_MAX_CELLS / 200 + 1 }, () => Array.from({ length: 200 }, () => '').join(',')).join('\n'),
      'a,b\n"x\ny"z', 'a,"b', '"a"b', 'a"', '\uFEFF', '"",""\r\n,', '\n\n\r\r', 'a,\r\nb,',
    ];
    for (const text of cases) expect(outcome(() => parseCsv(text))).toEqual(outcome(() => referenceParseCsv(text)));
    expect(CSV_MAX_BYTES).toBe(50 * 1024 * 1024);
  });
});
