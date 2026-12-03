// Calibration: for every supported formula cell with a cached value, evaluate its formula
// from its precedents' cached values and compare. Below 99% agreement on a sheet, impact
// numbers on that sheet are labelled "low confidence".
import type { WorkbookView } from '../model.ts';
import { Evaluator, sameValue } from './evaluator.ts';
import { fromCell, isUnsupported } from './values.ts';

export interface SheetCalibration {
  readonly sheet: string;
  readonly checked: number;
  readonly agreed: number;
  readonly unsupported: number;
  readonly rate: number | null; // null when nothing could be checked
  readonly lowConfidence: boolean;
  readonly mismatches: readonly { cell: string; cached: string; computed: string }[];
}

export const AGREEMENT_THRESHOLD = 0.99;

export function calibrate(wb: WorkbookView, addrOf: (row: number, col: number) => string): SheetCalibration[] {
  const ev = new Evaluator(wb);
  return wb.sheets().map((sheet) => {
    let checked = 0;
    let agreed = 0;
    let unsupportedCount = 0;
    const mismatches: { cell: string; cached: string; computed: string }[] = [];
    for (const cell of sheet.entries()) {
      if (cell.formula === undefined) continue;
      if (cell.unsupported && cell.unsupported.length > 0) { unsupportedCount++; continue; }
      if (cell.value === null) continue; // no cached value to compare with
      const computed = ev.evaluateFormula(sheet.name, cell.row, cell.col);
      if (isUnsupported(computed)) { unsupportedCount++; continue; }
      checked++;
      if (sameValue(computed, fromCell(cell.value))) agreed++;
      else if (mismatches.length < 20) {
        mismatches.push({ cell: addrOf(cell.row, cell.col), cached: JSON.stringify(cell.value), computed: JSON.stringify(computed) });
      }
    }
    const rate = checked === 0 ? null : agreed / checked;
    return Object.freeze({
      sheet: sheet.name, checked, agreed, unsupported: unsupportedCount, rate,
      lowConfidence: rate !== null && rate < AGREEMENT_THRESHOLD,
      mismatches: Object.freeze(mismatches),
    });
  });
}
