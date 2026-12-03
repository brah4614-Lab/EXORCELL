// Deterministic finding IDs and ordering.
import { parseA1 } from '../core/a1.ts';
import { sha256Text } from './sha256.ts';
import { CONFIDENCE_RANK, type DetectorId, type Finding } from './types.ts';

/** First 16 hex characters of SHA-256 over (detector, sheet, anchor, kind). */
export function findingId(detector: DetectorId, sheet: string, anchor: string, kind: string): string {
  return sha256Text([detector, sheet, anchor, kind].join('\u001f')).slice(0, 16);
}

const DETECTOR_ORDER: Record<DetectorId, number> = { 'range-ghost': 0, 'imposter-cell': 1, truncation: 2 };

/** Confidence rank -> sheet index -> row -> column -> detector -> id. */
export function sortFindings(findings: readonly Finding[], sheetOrder: readonly string[]): Finding[] {
  const pos = (f: Finding) => parseA1(f.anchor) ?? { row: 0, col: 0 };
  return [...findings].sort((a, b) => {
    const pa = pos(a);
    const pb = pos(b);
    return (
      CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence] ||
      sheetOrder.indexOf(a.sheet) - sheetOrder.indexOf(b.sheet) ||
      pa.row - pb.row ||
      pa.col - pb.col ||
      DETECTOR_ORDER[a.detector] - DETECTOR_ORDER[b.detector] ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
  });
}
