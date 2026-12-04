// Detector 3: Truncation Wraith.
// - Limit signal: data ends exactly at the container's row/column limit -> HIGH "possible truncation".
// - Source comparison (on request): keys compared as multisets; CONFIRMED only with keys and
//   the user's same-scope confirmation; the cause (tail-cut / limit-hit / unknown) is always
//   labelled as inferred, never as proven.
import { addr } from '../core/a1.ts';
import type { CellModel, SheetView, WorkbookView } from '../core/model.ts';
import { isEmptyCell } from '../core/model.ts';
import { numberToText } from '../core/evaluator/values.ts';
import { findingId } from '../findings/ids.ts';
import type { Finding } from '../findings/types.ts';

function limitHit(sheet: SheetView, model: WorkbookView): { rows: boolean; cols: boolean } {
  return { rows: sheet.lastRow + 1 === model.limits.maxRows, cols: sheet.lastCol + 1 === model.limits.maxCols };
}

export function detectTruncationLimit(model: WorkbookView): Finding[] {
  const out: Finding[] = [];
  for (const sheet of model.sheets()) {
    const hit = limitHit(sheet, model);
    if (!hit.rows && !hit.cols) continue;
    const anchorRow = hit.rows ? sheet.lastRow : 0;
    const anchorCol = hit.rows ? (sheet.cellsInRow(sheet.lastRow).find((c) => !isEmptyCell(c))?.col ?? 0) : sheet.lastCol;
    const anchor = addr(anchorRow, anchorCol);
    const which = hit.rows ? `row ${model.limits.maxRows.toLocaleString('en-US')}` : `column ${model.limits.maxCols}`;
    const fmt = model.container === 'xls' ? 'legacy XLS' : model.container.toUpperCase();
    out.push(Object.freeze({
      id: findingId('truncation', sheet.name, anchor, 'limit-reached'),
      detector: 'truncation',
      kind: 'limit-reached',
      confidence: 'HIGH',
      sheet: sheet.name,
      anchor,
      cells: Object.freeze([anchor]),
      title: 'Truncation Wraith: possible truncation at a format limit',
      explanation:
        `The data on this sheet ends exactly at ${which}, the last ${hit.rows ? 'row' : 'column'} a ${fmt} sheet can hold. ` +
        'Records after it may have been silently cut off. Compare with the source file to confirm.',
      evidence: Object.freeze({
        container: model.container, rowLimit: model.limits.maxRows, colLimit: model.limits.maxCols,
        lastRow: sheet.lastRow + 1, lastColumn: sheet.lastCol + 1, limitReached: hit.rows ? 'rows' : 'columns',
      }),
    }));
  }
  return out;
}

export interface CompareRequest {
  readonly sheet: string;
  readonly csvRows: readonly (readonly string[])[];
  readonly hasHeader: boolean;
  readonly sourceKeyColumn?: number;
  readonly sheetKeyColumn?: number;
  readonly sameScopeConfirmed: boolean;
}

export type CompareMethod = 'keys' | 'count';

export interface CompareResult {
  readonly method: CompareMethod;
  readonly sourceRecords: number;
  readonly sheetRecords: number;
  readonly totalMissing: number;
  readonly totalExtra: number;
  readonly noLossDetected: boolean;
  readonly inferredCause: readonly ('tail-cut' | 'limit-hit' | 'unknown')[];
  readonly findings: readonly Finding[];
}

function cellKeyText(c: CellModel | undefined): string {
  if (!c || c.value === null) return '';
  if (typeof c.value === 'number') return numberToText(c.value);
  if (typeof c.value === 'boolean') return c.value ? 'TRUE' : 'FALSE';
  if (typeof c.value === 'object') return c.value.error;
  return c.value.trim();
}

/** Sheet records: non-empty rows below the first non-empty (header) row, top to bottom. */
function sheetRecords(sheet: SheetView): number[] {
  const rows = new Set<number>();
  for (const c of sheet.entries()) if (!isEmptyCell(c)) rows.add(c.row);
  const sorted = [...rows].sort((a, b) => a - b);
  return sorted.slice(1);
}

function multiset(keys: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1);
  return m;
}

/** tail-cut iff the sheet key sequence is a strict prefix of the source key sequence. */
export function isTailCut(src: readonly string[], sh: readonly string[]): boolean {
  if (sh.length >= src.length) return false;
  for (let i = 0; i < sh.length; i++) if (sh[i] !== src[i]) return false;
  return true;
}

export function compareSource(model: WorkbookView, req: CompareRequest): CompareResult {
  const sheet = model.sheet(req.sheet);
  if (!sheet) throw new Error(`Unknown sheet: ${req.sheet}`);
  const records = sheetRecords(sheet);
  const srcRows = req.hasHeader ? req.csvRows.slice(1) : req.csvRows;
  const hit = limitHit(sheet, model);
  const limitCause = hit.rows || hit.cols;
  const keyed = req.sourceKeyColumn !== undefined && req.sheetKeyColumn !== undefined;
  const anchorRow = records.length ? records[records.length - 1] : Math.max(sheet.lastRow, 0);
  const anchorCol = keyed ? req.sheetKeyColumn! : 0;
  const anchor = addr(anchorRow, anchorCol);
  const findings: Finding[] = [];
  const base = { detector: 'truncation' as const, sheet: sheet.name, anchor };

  if (!keyed) {
    const diff = srcRows.length - records.length;
    const cause: ('limit-hit' | 'unknown')[] = diff > 0 ? [limitCause ? 'limit-hit' : 'unknown'] : [];
    if (diff > 0) {
      findings.push(Object.freeze({
        ...base, kind: 'count-mismatch', id: findingId('truncation', sheet.name, anchor, 'count-mismatch'),
        confidence: 'HIGH', cells: Object.freeze([anchor]),
        title: 'Truncation Wraith: record count mismatch',
        explanation: `The source has ${diff.toLocaleString('en-US')} more records than the sheet (count-only comparison). Select a key column on each side to check which records are missing.`,
        evidence: Object.freeze({ method: 'count', sourceRecords: srcRows.length, sheetRecords: records.length, difference: diff, inferredCause: cause, causeIsInferred: true }),
      }));
    } else if (diff < 0) {
      findings.push(noteScope(base, sheet.name, anchor, `The sheet has ${(-diff).toLocaleString('en-US')} more records than the source (count-only). The files may cover different scopes.`, { method: 'count', sourceRecords: srcRows.length, sheetRecords: records.length }));
    }
    return Object.freeze({ method: 'count', sourceRecords: srcRows.length, sheetRecords: records.length, totalMissing: Math.max(0, diff), totalExtra: Math.max(0, -diff), noLossDetected: diff <= 0, inferredCause: cause, findings: Object.freeze(findings) });
  }

  if (!Number.isSafeInteger(req.sourceKeyColumn) || req.sourceKeyColumn! < 0 || req.sourceKeyColumn! >= 256
    || !Number.isSafeInteger(req.sheetKeyColumn) || req.sheetKeyColumn! < 0 || req.sheetKeyColumn! >= model.limits.maxCols) {
    throw new Error('Choose valid key columns before comparing records.');
  }
  const srcKeys = srcRows.map((r) => (r[req.sourceKeyColumn!] ?? '').trim());
  const shKeys = records.map((r) => cellKeyText(sheet.getCell(r, req.sheetKeyColumn!)));
  const blankSourceKeys = srcKeys.filter((k) => k.length === 0).length;
  const blankSheetKeys = shKeys.filter((k) => k.length === 0).length;
  if (blankSourceKeys > 0 || blankSheetKeys > 0) {
    // A blank is not a stable identifier. Refuse to infer missing records from incomplete keys;
    // return a visible NOTE rather than throwing or treating blank values as matching records.
    findings.push(noteScope(base, sheet.name, anchor,
      `Key comparison is incomplete: ${blankSourceKeys} blank source key(s) and ${blankSheetKeys} blank sheet key(s) were found. No loss result can be confirmed until both key columns are complete.`,
      { method: 'keys', blankSourceKeys, blankSheetKeys, comparisonComplete: false }));
    return Object.freeze({ method: 'keys', sourceRecords: srcRows.length, sheetRecords: records.length,
      totalMissing: 0, totalExtra: 0, noLossDetected: false, blankKeysPresent: true,
      inferredCause: Object.freeze([]), findings: Object.freeze(findings) });
  }
  const S = multiset(srcKeys);
  const T = multiset(shKeys);
  const missing: { key: string; count: number }[] = [];
  const extra: { key: string; count: number }[] = [];
  let totalMissing = 0;
  let totalExtra = 0;
  for (const [k, n] of S) { const m = n - (T.get(k) ?? 0); if (m > 0) { missing.push({ key: k, count: m }); totalMissing += m; } }
  for (const [k, n] of T) { const x = n - (S.get(k) ?? 0); if (x > 0) { extra.push({ key: k, count: x }); totalExtra += x; } }
  const dupes = (m: Map<string, number>) => [...m.values()].filter((n) => n > 1).length;
  const cause: ('tail-cut' | 'limit-hit' | 'unknown')[] = [];
  if (totalMissing > 0) {
    if (isTailCut(srcKeys, shKeys)) cause.push('tail-cut');
    if (limitCause) cause.push('limit-hit');
    if (cause.length === 0) cause.push('unknown');
    const confirmed = req.sameScopeConfirmed;
    findings.push(Object.freeze({
      ...base, kind: 'records-missing', id: findingId('truncation', sheet.name, anchor, 'records-missing'),
      confidence: confirmed ? 'CONFIRMED' : 'HIGH', cells: Object.freeze([anchor]),
      title: 'Truncation Wraith: records missing from the sheet',
      explanation:
        `${totalMissing.toLocaleString('en-US')} source record${totalMissing === 1 ? ' is' : 's are'} missing from the sheet (key multiset comparison). ` +
        `Inferred cause: ${cause.join(' + ')}.` +
        (confirmed ? '' : ' Confirm that both files cover the same scope to confirm the loss.'),
      evidence: Object.freeze({
        method: 'keys', sourceRecords: srcRows.length, sheetRecords: records.length, totalMissing,
        missingKeys: missing.slice(0, 20), sameScopeConfirmed: confirmed, inferredCause: cause, causeIsInferred: true,
        duplicatedKeys: { source: dupes(S), sheet: dupes(T) },
      }),
    }));
  }
  if (totalExtra > 0) {
    findings.push(noteScope(base, sheet.name, anchor,
      `${totalExtra.toLocaleString('en-US')} key occurrence${totalExtra === 1 ? '' : 's'} appear more often in the sheet than in the source. The files may not cover the same scope.`,
      { method: 'keys', extraKeys: extra.slice(0, 20), totalExtra }));
  }
  return Object.freeze({
    method: 'keys', sourceRecords: srcRows.length, sheetRecords: records.length, totalMissing, totalExtra,
    noLossDetected: totalMissing === 0, inferredCause: cause, findings: Object.freeze(findings),
  });
}

function noteScope(base: { detector: 'truncation'; sheet: string; anchor: string }, sheet: string, anchor: string, explanation: string, evidence: Record<string, unknown>): Finding {
  return Object.freeze({
    ...base, kind: 'scope-note', id: findingId('truncation', sheet, anchor, 'scope-note'), confidence: 'NOTE',
    cells: Object.freeze([anchor]), title: 'Truncation Wraith: files may cover different scopes', explanation,
    evidence: Object.freeze(evidence),
  });
}
