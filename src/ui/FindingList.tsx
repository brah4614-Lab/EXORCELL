// Findings sorted by confidence, sheet, row, column (Requirement 8.1).
import type { Finding } from '../findings/types.ts';
import { DETECTOR_COVERAGE, DETECTOR_NAMES } from '../findings/types.ts';
import { SHIPPED_DETECTORS } from '../detectors/index.ts';
import { DETECTOR_ICONS } from './Grid.tsx';

interface Props {
  readonly findings: readonly Finding[];
  readonly selectedId: string | null;
  readonly onSelect: (f: Finding) => void;
}

export function FindingList({ findings, selectedId, onSelect }: Props) {
  if (findings.length === 0) {
    return (
      <section className="findings empty" aria-label="Findings" data-testid="no-findings">
        <h2>No possessions found</h2>
        <p>These detectors ran and found nothing. What they do not cover:</p>
        <ul>
          {SHIPPED_DETECTORS.map((d) => (
            <li key={d}><strong>{DETECTOR_NAMES[d]}</strong>: {DETECTOR_COVERAGE[d].doesNot}</li>
          ))}
        </ul>
      </section>
    );
  }
  return (
    <section className="findings" aria-label="Findings">
      <h2>{findings.length} possession{findings.length === 1 ? '' : 's'} found</h2>
      <ol className="finding-list">
        {findings.map((f) => (
          <li key={f.id}>
            <button
              type="button" className={`finding-item conf-${f.confidence.toLowerCase()}${f.id === selectedId ? ' selected' : ''}`}
              aria-pressed={f.id === selectedId} onClick={() => onSelect(f)} data-testid="finding-item"
            >
              <span className="fi-icon" aria-hidden="true">{DETECTOR_ICONS[f.detector]}</span>
              <span className="fi-body">
                <span className="fi-title">{f.title}</span>
                <span className="fi-meta">
                  <span className={`badge conf-${f.confidence.toLowerCase()}`}>{f.confidence}</span>
                  {' '}{DETECTOR_NAMES[f.detector]} · {f.sheet}!{f.anchor}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
