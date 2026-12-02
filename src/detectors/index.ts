// Runs the three shipped detectors and sorts findings deterministically.
import type { WorkbookView } from '../core/model.ts';
import { sortFindings } from '../findings/ids.ts';
import type { DetectorId, Finding } from '../findings/types.ts';
import { detectRangeGhost, type RangeGhostOptions } from './rangeGhost.ts';
import { detectImposterCell } from './imposterCell.ts';
import { detectTruncationLimit } from './truncation.ts';

export const SHIPPED_DETECTORS: readonly DetectorId[] = ['range-ghost', 'imposter-cell', 'truncation'];

export interface AnalyzeOptions extends RangeGhostOptions {
  readonly onProgress?: (stage: string, pct: number) => void;
}

export function runDetectors(model: WorkbookView, options: AnalyzeOptions = {}): Finding[] {
  options.onProgress?.('Range Ghost', 40);
  const rg = detectRangeGhost(model, options);
  options.onProgress?.('Imposter Cell', 65);
  const ic = detectImposterCell(model);
  options.onProgress?.('Truncation Wraith', 85);
  const tr = detectTruncationLimit(model);
  return sortFindings([...rg, ...ic, ...tr], model.sheets().map((s) => s.name));
}

export function runDetector(id: DetectorId, model: WorkbookView, options: AnalyzeOptions = {}): Finding[] {
  switch (id) {
    case 'range-ghost': return detectRangeGhost(model, options);
    case 'imposter-cell': return detectImposterCell(model);
    case 'truncation': return detectTruncationLimit(model);
  }
}
