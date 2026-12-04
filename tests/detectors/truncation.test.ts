import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { compareSource, detectTruncationLimit, isTailCut } from '../../src/detectors/truncation.ts';
import { CSV_MAX_BYTES, decodeCsvBytes, parseCsv, CsvError, validateCsvByteLength } from '../../src/io/sourceCsv.ts';
import { WorkbookModel, type CellInput } from '../../src/core/model.ts';

function sheetWithKeys(keys: string[], container: 'xls' | 'xlsx' = 'xlsx', startRow = 0): WorkbookModel {
  const cells: CellInput[] = [{ row: startRow, col: 0, value: 'Key' }];
  keys.forEach((k, i) => cells.push({ row: startRow + 1 + i, col: 0, value: k }));
  return new WorkbookModel({ fileName: 't', container, sha256: '', sheets: [{ name: 'S', cells }] });
}
const csv = (keys: string[]) => [['Key'], ...keys.map((k) => [k])];
const cmp = (src: string[], sh: string[], opts: { keys?: boolean; scope?: boolean } = {}) =>
  compareSource(sheetWithKeys(sh), {
    sheet: 'S', csvRows: csv(src), hasHeader: true, sameScopeConfirmed: opts.scope ?? false,
    ...(opts.keys === false ? {} : { sourceKeyColumn: 0, sheetKeyColumn: 0 }),
  });

describe('Truncation Wraith: limit signal', () => {
  it('reports HIGH possible truncation when data ends at the XLS row limit', () => {
    const cells: CellInput[] = [{ row: 0, col: 0, value: 'h' }, { row: 65535, col: 0, value: 1 }];
    const wb = new WorkbookModel({ fileName: 't.xls', container: 'xls', sha256: '', sheets: [{ name: 'S', cells }] });
    const [f] = detectTruncationLimit(wb);
    expect(f).toMatchObject({ confidence: 'HIGH', kind: 'limit-reached', anchor: 'A65536' });
    expect(f.title).toContain('possible truncation');
  });
  it('is silent below the limit', () => {
    expect(detectTruncationLimit(sheetWithKeys(['a', 'b']))).toHaveLength(0);
  });
});

describe('Truncation Wraith: source comparison table (design.md)', () => {
  it('CONFIRMED only with keys and same-scope confirmation', () => {
    expect(cmp(['A', 'B', 'C'], ['A', 'B'], { scope: true }).findings[0].confidence).toBe('CONFIRMED');
    expect(cmp(['A', 'B', 'C'], ['A', 'B'], { scope: false }).findings[0].confidence).toBe('HIGH');
  });
  it('count-only is HIGH at most even with scope confirmation', () => {
    const r = cmp(['A', 'B', 'C'], ['A', 'B'], { keys: false, scope: true });
    expect(r.method).toBe('count');
    expect(r.findings[0]).toMatchObject({ confidence: 'HIGH', kind: 'count-mismatch' });
  });
  it('NOTE for extras and for a larger sheet; no finding when nothing is missing', () => {
    expect(cmp(['A'], ['A', 'B']).findings.map((f) => f.confidence)).toEqual(['NOTE']);
    expect(cmp(['A'], ['A', 'B'], { keys: false }).findings.map((f) => f.confidence)).toEqual(['NOTE']);
    const none = cmp(['A', 'B'], ['B', 'A'], { scope: true });
    expect(none.findings).toHaveLength(0);
    expect(none.noLossDetected).toBe(true);
    expect(cmp(['A', 'B'], ['C', 'D'], { keys: false }).noLossDetected).toBe(true);
  });
  it('multiset: [A, A, B] vs [A, B] -> 1 missing A', () => {
    const r = cmp(['A', 'A', 'B'], ['A', 'B'], { scope: true });
    expect(r.totalMissing).toBe(1);
    expect(r.findings[0].evidence.missingKeys).toEqual([{ key: 'A', count: 1 }]);
  });
  it('returns an incomplete NOTE and never confirms when either key column contains blanks', () => {
    const r = cmp(['A', '', 'C'], ['A', 'B'], { scope: true });
    expect(r).toMatchObject({ blankKeysPresent: true, noLossDetected: false, totalMissing: 0 });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0].confidence).toBe('NOTE');
    expect(r.findings[0].explanation).toContain('blank source key');
  });

  it('tail-cut must-hold cases', () => {
    expect(isTailCut(['A', 'B', 'C', 'D'], ['A', 'B'])).toBe(true);
    expect(isTailCut(['A', 'B', 'C', 'D'], ['B', 'A'])).toBe(false);
    expect(isTailCut(['A', 'B', 'C', 'D'], ['A', 'C'])).toBe(false);
    expect(isTailCut(['A', 'A', 'B'], ['A', 'A'])).toBe(true);
    expect(isTailCut(['A', 'B', 'A'], ['A', 'A'])).toBe(false);
    expect(cmp(['A', 'B', 'C', 'D'], ['A', 'C']).inferredCause).toEqual(['unknown']);
    expect(cmp(['A', 'B', 'C', 'D'], ['A', 'B']).inferredCause).toEqual(['tail-cut']);
  });
});

describe('Property 7: truncation comparison is exact and honest', () => {
  const keyArr = fc.array(fc.constantFrom('A', 'B', 'C', 'D', 'E'), { maxLength: 25 });
  it('totalMissing is the multiset difference; CONFIRMED iff keys + scope + missing; tail-cut iff strict prefix', () => {
    fc.assert(fc.property(keyArr, keyArr, fc.boolean(), fc.boolean(), (src, sh, keyed, scope) => {
      const r = cmp(src, sh, { keys: keyed, scope });
      const count = (xs: string[], k: string) => xs.filter((x) => x === k).length;
      const hasBlanks = src.some((k) => k.trim().length === 0) || sh.some((k) => k.trim().length === 0);
      const expectedMissing = [...new Set(src.filter((k) => k.trim().length > 0))].reduce((t, k) => t + Math.max(0, count(src, k) - count(sh, k)), 0);
      const confirmed = r.findings.some((f) => f.confidence === 'CONFIRMED');
      if (keyed && hasBlanks) {
        expect(r).toMatchObject({ blankKeysPresent: true, noLossDetected: false, totalMissing: 0 });
        expect(confirmed).toBe(false);
      } else if (keyed) {
        expect(r.totalMissing).toBe(expectedMissing);
        for (const m of (r.findings.find((f) => f.kind === 'records-missing')?.evidence.missingKeys ?? []) as { key: string; count: number }[]) {
          expect(m.count).toBe(count(src, m.key) - count(sh, m.key));
        }
        expect(confirmed).toBe(scope && expectedMissing > 0);
        if (expectedMissing > 0) {
          const prefix = sh.length < src.length && sh.every((k, i) => k === src[i]);
          expect(r.inferredCause.includes('tail-cut')).toBe(prefix);
          if (!scope) expect(r.findings.find((f) => f.kind === 'records-missing')!.confidence).toBe('HIGH');
        }
      } else {
        expect(confirmed).toBe(false);
      }
      for (const f of r.findings) {
        if (f.evidence.inferredCause) expect(f.evidence.causeIsInferred).toBe(true);
      }
    }), { numRuns: 500 });
  });
});

describe('CSV parser', () => {
  it('rejects invalid UTF-8 and rejects oversized byte buffers before decoding', () => {
    expect(() => decodeCsvBytes(new Uint8Array([0xc3, 0x28]))).toThrow(/valid UTF-8/);
    expect(() => validateCsvByteLength(CSV_MAX_BYTES)).not.toThrow();
    expect(() => validateCsvByteLength(CSV_MAX_BYTES + 1)).toThrow(CsvError);
  });
  it('rejects excessive columns, oversized fields and row-count exhaustion', () => {
    expect(() => parseCsv(Array.from({ length: 257 }, () => 'x').join(','))).toThrow(/256-column/);
    expect(() => parseCsv('x'.repeat(1024 * 1024 + 1))).toThrow(/1 MiB field-size/);
    expect(() => parseCsv(Array.from({ length: 250_001 }, () => 'x').join(String.fromCharCode(10)))).toThrow(/250,000-row/);
  });
  it('parses RFC 4180 quoting, CRLF and a BOM', () => {
    expect(parseCsv('﻿a,b\r\n"x,1","he said ""hi"""\n\n"multi\nline",2')).toEqual([
      ['a', 'b'], ['x,1', 'he said "hi"'], ['multi\nline', '2'],
    ]);
  });
  it('reports problems with a line number', () => {
    expect(() => parseCsv('a,"b\nc')).toThrow(CsvError);
    expect(() => parseCsv('a,b"c"')).toThrow(/line 1/);
  });
});
