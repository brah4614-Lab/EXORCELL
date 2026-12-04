// Detail of one finding: explanation, evidence, impact, and the non-destructive fix preview.
import type { Finding } from '../findings/types.ts';
import { DETECTOR_NAMES } from '../findings/types.ts';
import type { FixPreviewResult } from '../detectors/fixPreview.ts';
import { DETECTOR_ICONS } from './Grid.tsx';

interface Props {
  readonly finding: Finding;
  readonly preview: FixPreviewResult | null;
  readonly previewBusy: boolean;
  readonly onPreview: () => void;
}

export function FindingCard({ finding: f, preview, previewBusy, onPreview }: Props) {
  return (
    <article className="finding-card" aria-labelledby="fc-title" data-testid="finding-card">
      <header>
        <h2 id="fc-title"><span aria-hidden="true">{DETECTOR_ICONS[f.detector]} </span>{f.title}</h2>
        <p className="fc-meta">
          <span className={`badge conf-${f.confidence.toLowerCase()}`}>{f.confidence}</span>{' '}
          {DETECTOR_NAMES[f.detector]} · <span className="mono">{f.sheet}!{f.anchor}</span> · ID <span className="mono">{f.id}</span>
        </p>
      </header>
      <p className="fc-explanation">{f.explanation}</p>
      {f.impact ? (
        <p className="fc-impact" data-testid="impact">
          Impact on {f.impact.cell}: <span className="mono">{String(f.impact.before)}</span> →{' '}
          <span className="mono">{String(f.impact.after)}</span>
          {f.impact.lowConfidence ? <em> (low confidence: evaluator agreement on this sheet is below 99%)</em> : null}
        </p>
      ) : null}
      {f.suggestedFix ? (
        <div className="fc-fix">
          <p>
            Suggested fix in {f.suggestedFix.cell}: <span className="mono">{f.suggestedFix.from}</span> →{' '}
            <span className="mono">{f.suggestedFix.to}</span>
          </p>
          <button type="button" className="btn primary" onClick={onPreview} disabled={previewBusy} data-testid="preview-fix">
            Exorcise (preview)
          </button>
          <span className="fc-note"> The original file and model are never modified.</span>
        </div>
      ) : null}
      {preview ? (
        <div className="fc-preview" data-testid="preview-result">
          <h3>Preview {preview.findingResolved ? '— the finding disappears after the fix' : '— the finding remains'}</h3>
          <table>
            <thead><tr><th scope="col">Cell</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
            <tbody>
              {preview.changes.map((c) => (
                <tr key={`${c.sheet}!${c.cell}`}>
                  <th scope="row" className="mono">{c.sheet}!{c.cell}</th>
                  <td><span className="mono">{c.beforeFormula ?? ''}</span> {c.before}</td>
                  <td><span className="mono">{c.afterFormula ?? ''}</span> {c.after}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {preview.truncated ? (
            <p className="fc-note" role="status" data-testid="preview-truncated">
              Showing the first {preview.changes.length} of {preview.totalChanges.toLocaleString('en-US')} affected cell changes. This preview is truncated; inspect the remaining affected cells before relying on it.
            </p>
          ) : null}
        </div>
      ) : null}
      <details className="fc-evidence" open>
        <summary>Evidence</summary>
        <pre className="mono">{JSON.stringify(f.evidence, null, 2)}</pre>
      </details>
    </article>
  );
}
