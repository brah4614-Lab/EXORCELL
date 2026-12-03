// Finding model shared by detectors, the worker protocol, the UI and exports.
export type Confidence = 'CONFIRMED' | 'HIGH' | 'MEDIUM' | 'NOTE';
export type DetectorId = 'range-ghost' | 'imposter-cell' | 'truncation';

export interface SuggestedFix { readonly cell: string; readonly from: string; readonly to: string }
export interface Impact {
  readonly cell: string;
  readonly before: number | string;
  readonly after: number | string;
  readonly lowConfidence?: boolean;
}

export interface Finding {
  readonly id: string;
  readonly detector: DetectorId;
  readonly kind: string;
  readonly confidence: Confidence;
  readonly sheet: string;
  readonly anchor: string;
  readonly cells: readonly string[];
  readonly title: string;
  readonly explanation: string;
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly suggestedFix?: SuggestedFix;
  readonly impact?: Impact;
}

export const CONFIDENCE_RANK: Readonly<Record<Confidence, number>> = { CONFIRMED: 0, HIGH: 1, MEDIUM: 2, NOTE: 3 };

export const DETECTOR_NAMES: Readonly<Record<DetectorId, string>> = {
  'range-ghost': 'Range Ghost',
  'imposter-cell': 'Imposter Cell',
  truncation: 'Truncation Wraith',
};

export const DETECTOR_COVERAGE: Readonly<Record<DetectorId, { does: string; doesNot: string }>> = {
  'range-ghost': {
    does: 'SUM/AVERAGE/MIN/MAX/COUNT/COUNTA over one row or column range that stops short of adjacent numeric data.',
    doesNot: 'Multi-area or 2-D ranges, ranges on other sheets, or aggregates hidden inside larger formulas.',
  },
  'imposter-cell': {
    does: 'Formulas that break the copied pattern of a formula run, and hard-coded numbers inside such a run.',
    doesNot: 'Runs shorter than 3 cells, sequences where fewer than two-thirds of cells are formulas.',
  },
  truncation: {
    does: 'Data that ends exactly at a file-format row/column limit, and records missing compared with a source CSV.',
    doesNot: 'Truncation below the format limit unless a source file is compared.',
  },
};
