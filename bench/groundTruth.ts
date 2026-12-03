// Ground truth: a finding is a true positive when detector, sheet and anchor cell match.
import type { DetectorId, Finding } from '../src/findings/types.ts';

export interface GroundTruth { readonly detector: DetectorId; readonly sheet: string; readonly cell: string }

export interface Score { tp: number; fp: number; fn: number }

export function score(findings: readonly Finding[], truth: readonly GroundTruth[], detectors: readonly DetectorId[]) {
  const out = Object.fromEntries(detectors.map((d) => [d, { tp: 0, fp: 0, fn: 0 }])) as Record<DetectorId, Score>;
  const misses: { kind: 'fp' | 'fn'; detector: DetectorId; sheet: string; cell: string }[] = [];
  const key = (d: string, s: string, c: string) => `${d}|${s}|${c}`;
  const truthKeys = new Set(truth.map((t) => key(t.detector, t.sheet, t.cell)));
  const found = new Set<string>();
  for (const f of findings) {
    const k = key(f.detector, f.sheet, f.anchor);
    if (found.has(k)) continue; // one finding per (detector, cell)
    found.add(k);
    if (truthKeys.has(k)) out[f.detector].tp++;
    else { out[f.detector].fp++; misses.push({ kind: 'fp', detector: f.detector, sheet: f.sheet, cell: f.anchor }); }
  }
  for (const t of truth) {
    if (!found.has(key(t.detector, t.sheet, t.cell))) {
      out[t.detector].fn++;
      misses.push({ kind: 'fn', detector: t.detector, sheet: t.sheet, cell: t.cell });
    }
  }
  return { scores: out, misses };
}
