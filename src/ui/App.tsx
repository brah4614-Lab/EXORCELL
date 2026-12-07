// Application shell: drop zone -> analysis (with progress and Cancel) -> grid, findings,
// detail drawer, source comparison, exports and diagnostics. All work runs in the worker.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { WorkerClient, RequestFailed, type ClientState } from '../worker/client.ts';
import type { ComparisonResult, DownloadFile, ModelSummary, ReplicaId, RequestBody } from '../worker/protocol.ts';
import type { Finding } from '../findings/types.ts';
import type { FixPreviewResult } from '../detectors/fixPreview.ts';
import { sortFindings } from '../findings/ids.ts';
import { toJsonReport, toMarkdownReport } from '../findings/export.ts';
import { SHIPPED_DETECTORS } from '../detectors/index.ts';
import { DropZone } from './DropZone.tsx';
import { Grid } from './Grid.tsx';
import { FindingList } from './FindingList.tsx';
import { FindingCard } from './FindingCard.tsx';
import { SourceCompare, type CompareInput } from './SourceCompare.tsx';
import { downloadBytes } from './download.ts';
import { setRule } from './dynamicStyles.ts';
import { FILE_LIMITS } from '../io/limits.ts';

export const APP_VERSION = '1.1.0';

interface Result {
  summary: ModelSummary;
  findings: Finding[];
  files?: DownloadFile[];
  csvText?: string;
  replica?: ReplicaId;
}

export function App({ client }: { client: WorkerClient }) {
  const [cs, setCs] = useState<ClientState>(client.state);
  const [progress, setProgress] = useState<{ stage: string; pct: number } | null>(null);
  const [error, setError] = useState<{ message: string; retryable: boolean } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [comparison, setComparison] = useState<ComparisonResult | null>(null);
  const [sheetName, setSheetName] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<FixPreviewResult | null>(null);
  const [lastRequest, setLastRequest] = useState<
    | { kind: 'worker'; body: RequestBody; replica?: ReplicaId }
    | { kind: 'file'; file: File }
    | null
  >(null);
  const [showCompare, setShowCompare] = useState(false);

  useEffect(() => client.subscribe(setCs), [client]);
  const ready = cs.status === 'ready';
  const busy = cs.status === 'busy';

  setRule('.progress-fill', { width: `${Math.max(2, Math.min(100, progress?.pct ?? 0))}%` });

  const allFindings = useMemo(
    () => (result ? sortFindings([...result.findings, ...(comparison?.findings ?? [])], result.summary.sheets.map((s) => s.name)) : []),
    [result, comparison],
  );
  const selected = allFindings.find((f) => f.id === selectedId) ?? null;
  const sheet = result?.summary.sheets.find((s) => s.name === sheetName) ?? result?.summary.sheets[0] ?? null;

  const handleFailure = useCallback((e: unknown) => {
    if (e instanceof RequestFailed) {
      if (e.reason === 'cancelled') setError({ message: 'Analysis cancelled. The worker was restarted; you can analyze again.', retryable: true });
      else if (e.reason === 'crash') setError({ message: `${e.message} The worker was restarted. Your analysis was not re-run automatically.`, retryable: true });
      else setError({ message: e.message, retryable: e.errorKind === 'internal-error' });
    } else {
      setError({ message: e instanceof Error ? e.message : String(e), retryable: true });
    }
  }, []);

  const run = useCallback(async (body: RequestBody, replica?: ReplicaId) => {
    setError(null);
    setProgress({ stage: 'Starting', pct: 1 });
    setLastRequest({ kind: 'worker', body, replica });
    try {
      const res = await client.request(body, (stage, pct) => setProgress({ stage, pct }));
      if (res.kind !== 'result') throw new Error('Unexpected response.');
      setResult({ summary: res.summary, findings: res.findings, files: res.files, csvText: res.csvText, replica });
      setComparison(null);
      setPreview(null);
      setSelectedId(res.findings[0]?.id ?? null);
      setSheetName(res.summary.sheets[0]?.name ?? null);
      setShowCompare(replica === 'phe');
    } catch (e) {
      handleFailure(e);
    } finally {
      setProgress(null);
    }
  }, [client, handleFailure]);

  const runFile = useCallback(async (file: File) => {
    // A new selection supersedes any previous retry target, even when this file is rejected locally.
    setLastRequest(null);
    const extension = file.name.toLowerCase();
    if (!extension.endsWith('.xlsx') && !extension.endsWith('.xls')) {
      setError({ message: 'Choose an Excel workbook in .xlsx or .xls format.', retryable: false });
      return;
    }
    if (file.size === 0) {
      setError({ message: 'The selected file is empty. Choose a non-empty Excel workbook.', retryable: false });
      return;
    }
    if (file.size > FILE_LIMITS.maxFileBytes) {
      const maxMiB = FILE_LIMITS.maxFileBytes / (1024 * 1024);
      setError({ message: `This file is larger than the ${maxMiB} MiB limit. No part of it was analyzed.`, retryable: false });
      return;
    }

    setError(null);
    setProgress({ stage: 'Reading the workbook locally', pct: 2 });
    setLastRequest({ kind: 'file', file });
    try {
      // Keep the File object for a possible retry; only its fresh ArrayBuffer is transferred to the worker.
      const bytes = await file.arrayBuffer();
      const res = await client.request(
        { kind: 'analyze', fileName: file.name, bytes },
        (stage, pct) => setProgress({ stage, pct }),
      );
      if (res.kind !== 'result') throw new Error('Unexpected response.');
      setResult({ summary: res.summary, findings: res.findings });
      // Do not retain the source File after a successful import; the parsed result is self-contained.
      setLastRequest(null);
      setComparison(null);
      setPreview(null);
      setSelectedId(res.findings[0]?.id ?? null);
      setSheetName(res.summary.sheets[0]?.name ?? null);
      setShowCompare(false);
    } catch (e) {
      handleFailure(e);
    } finally {
      setProgress(null);
    }
  }, [client, handleFailure]);

  const resetAnalysis = useCallback(async () => {
    setResult(null);
    setError(null);
    setLastRequest(null);
    setComparison(null);
    setPreview(null);
    setSelectedId(null);
    setSheetName(null);
    setShowCompare(false);
    try {
      const res = await client.request({ kind: 'reset' });
      if (res.kind !== 'reset') throw new Error('Unexpected worker reset response.');
    } catch (e) {
      handleFailure(e);
    }
  }, [client, handleFailure]);

  const retry = () => {
    if (cs.status === 'failed') { client.retry(); return; }
    if (lastRequest?.kind === 'file') void runFile(lastRequest.file);
    else if (lastRequest?.kind === 'worker') void run(lastRequest.body, lastRequest.replica);
    else setError(null);
  };

  const selectFinding = (f: Finding) => {
    setSelectedId(f.id);
    setPreview(null);
    if (f.sheet !== sheet?.name) setSheetName(f.sheet);
  };

  const doPreview = async () => {
    if (!selected) return;
    try {
      const res = await client.request({ kind: 'previewFix', findingId: selected.id });
      if (res.kind === 'preview') setPreview(res.result);
    } catch (e) { handleFailure(e); }
  };

  const doCompare = async (input: CompareInput) => {
    try {
      const res = await client.request({ kind: 'compareSource', ...input });
      if (res.kind === 'comparison') {
        setComparison(res.comparison);
        if (res.comparison.findings[0]) setSelectedId(res.comparison.findings[0].id);
      }
    } catch (e) { handleFailure(e); }
  };

  const report = () => ({
    fileName: result!.summary.fileName, sha256: result!.summary.sha256, container: result!.summary.container,
    findings: allFindings, detectorsRun: SHIPPED_DETECTORS, appVersion: APP_VERSION,
    calibration: result!.summary.calibration.map((c) => ({ sheet: c.sheet, rate: c.rate, checked: c.checked, lowConfidence: c.lowConfidence })),
  });
  const base = result?.summary.fileName.replace(/\.[^.]+$/, '') ?? 'report';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span aria-hidden="true">🕯️</span> EXORCELL</div>
        <p className="local-badge" data-testid="local-badge"><span aria-hidden="true">🔒 </span>Processed locally: nothing uploaded</p>
        <p className={`worker-status ws-${cs.status}`} role="status" data-testid="worker-status">
          {cs.status === 'ready' ? 'Ready' : cs.status === 'busy' ? 'Analyzing…' : cs.status === 'failed' ? 'Worker failed' : 'Starting the local analysis worker…'}
        </p>
        {result ? <button type="button" className="btn ghost" disabled={!ready} onClick={() => void resetAnalysis()}>New analysis</button> : null}
      </header>

      {cs.status === 'failed' ? (
        <div className="alert failed" role="alert" data-testid="worker-failed">
          <p>{cs.failure} Analysis is disabled until the worker starts.</p>
          <button type="button" className="btn primary" onClick={() => client.retry()} data-testid="retry-worker">Retry</button>
        </div>
      ) : null}
      {cs.notice && !error ? <div className="alert notice" role="status">{cs.notice}</div> : null}
      {error ? (
        <div className="alert error" role="alert" data-testid="error">
          <p>{error.message}</p>
          {error.retryable && lastRequest ? (
            <button type="button" className="btn" onClick={retry} disabled={!ready} data-testid="retry-request">Retry</button>
          ) : null}
          <button type="button" className="btn ghost" onClick={() => setError(null)}>Dismiss</button>
        </div>
      ) : null}

      {progress ? (
        <div className="progress" role="status" aria-live="polite" data-testid="progress">
          <p>{progress.stage}… <span className="mono">{progress.pct}%</span></p>
          <div className="progress-track"><div className="progress-fill" /></div>
          <button type="button" className={busy ? 'btn danger' : 'btn ghost'} onClick={() => client.cancel()} disabled={!busy} data-testid="cancel">{busy ? 'Cancel' : 'Preparing…'}</button>
        </div>
      ) : null}

      {!result ? (
        <DropZone disabled={!ready || progress !== null} onReplica={(w) => void run({ kind: 'replica', which: w }, w)} onFile={(file) => void runFile(file)} />
      ) : (
        <main className="workspace">
          <div className="sheet-tabs" role="tablist" aria-label="Sheets">
            {result.summary.sheets.map((s) => (
              <button key={s.name} type="button" role="tab" aria-selected={s.name === sheet?.name} className="tab" onClick={() => setSheetName(s.name)}>
                {s.name}
              </button>
            ))}
            <span className="file-meta">{result.summary.fileName} · {result.summary.container.toUpperCase()} · SHA-256 <span className="mono">{result.summary.sha256.slice(0, 12)}…</span></span>
          </div>
          <div className="panes">
            {sheet ? <Grid sheet={sheet} findings={allFindings} selected={selected} /> : null}
            <aside className="side">
              <FindingList findings={allFindings} selectedId={selectedId} onSelect={selectFinding} />
              <div className="actions">
                <button type="button" className="btn" data-testid="export-json"
                  onClick={() => downloadBytes(`${base}-exorcell.json`, 'application/json', toJsonReport(report()))}>Export JSON</button>
                <button type="button" className="btn" data-testid="export-md"
                  onClick={() => downloadBytes(`${base}-exorcell.md`, 'text/markdown', toMarkdownReport(report()))}>Export Markdown</button>
                {result.files?.map((f) => (
                  <button key={f.name} type="button" className="btn" data-testid={`download-${f.name}`}
                    onClick={() => downloadBytes(f.name, f.mime, f.bytes)}>Download {f.name}</button>
                ))}
                <button type="button" className="btn" aria-expanded={showCompare} onClick={() => setShowCompare(!showCompare)} data-testid="toggle-compare">
                  Compare with source CSV
                </button>
              </div>
              <Diagnostics summary={result.summary} />
            </aside>
          </div>
          <section className="drawer" aria-label="Finding details">
            {showCompare ? (
              <SourceCompare
                sheets={result.summary.sheets} busy={busy} result={comparison} onCompare={(i) => void doCompare(i)}
                generatedCsv={result.csvText ? { name: 'illustrative-phe-source.csv', text: result.csvText } : undefined}
              />
            ) : null}
            {selected ? <FindingCard finding={selected} preview={preview} previewBusy={busy} onPreview={() => void doPreview()} /> : null}
          </section>
        </main>
      )}
      <footer className="footer">
        <p>
          EXORCELL {APP_VERSION} · MIT licensed · Spreadsheet contents never leave this tab; there is no server, upload,
          telemetry or account. Findings are evidence for review, not automatic corrections.
        </p>
        <p className="owner" data-testid="owner-attribution">
          Designer &amp; individual project owner: Raed Alhamdan
        </p>
      </footer>
    </div>
  );
}

function Diagnostics({ summary }: { summary: ModelSummary }) {
  return (
    <details className="diagnostics" data-testid="diagnostics">
      <summary>Diagnostics</summary>
      <table>
        <thead><tr><th scope="col">Sheet</th><th scope="col">Evaluator agreement</th><th scope="col">Checked</th><th scope="col">Unsupported</th></tr></thead>
        <tbody>
          {summary.calibration.map((c) => (
            <tr key={c.sheet}>
              <th scope="row">{c.sheet}</th>
              <td>{c.rate === null ? 'n/a' : `${(c.rate * 100).toFixed(1)}%`}{c.lowConfidence ? ' (low confidence)' : ''}</td>
              <td>{c.checked}</td>
              <td>{c.unsupported}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mono small">
        {Object.entries(summary.timings).map(([k, v]) => `${k}: ${v} ms`).join(' · ')}
        {summary.zipEntries !== undefined ? ` · ZIP entries checked: ${summary.zipEntries}` : ''}
      </p>
    </details>
  );
}
