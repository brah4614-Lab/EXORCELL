// Source CSV comparison dialog (Requirement 6.2): sheet, header toggle, optional key column
// on each side, and the same-scope confirmation (unchecked by default).
import { useState, type FormEvent } from 'react';
import { colToLetters } from '../core/a1.ts';
import { CSV_MAX_BYTES } from '../io/sourceCsv.ts';
import type { ComparisonResult, SheetData } from '../worker/protocol.ts';

export interface CompareInput {
  sheet: string;
  csvBytes: ArrayBuffer;
  hasHeader: boolean;
  sourceKeyColumn?: number;
  sheetKeyColumn?: number;
  sameScopeConfirmed: boolean;
}

interface Props {
  readonly sheets: readonly SheetData[];
  readonly busy: boolean;
  readonly generatedCsv?: { name: string; text: string };
  readonly result: ComparisonResult | null;
  readonly onCompare: (input: CompareInput) => void;
}

export function SourceCompare({ sheets, busy, generatedCsv, result, onCompare }: Props) {
  const [sheet, setSheet] = useState(sheets[0]?.name ?? '');
  const [hasHeader, setHasHeader] = useState(true);
  const [useKeys, setUseKeys] = useState(false);
  const [srcKey, setSrcKey] = useState(0);
  const [sheetKey, setSheetKey] = useState(0);
  const [scope, setScope] = useState(false);
  // A chosen file is kept as the File handle and read only when Compare is pressed, straight into the
  // buffer that is transferred to the worker: no 50 MB copy is held on the main thread, and no
  // second copy is made per comparison. The generated replica CSV is small and kept as bytes.
  const [csv, setCsv] = useState<{ name: string; file?: File; bytes?: Uint8Array } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const sd = sheets.find((s) => s.name === sheet);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!csv) return;
    let csvBytes: ArrayBuffer;
    if (csv.file) {
      try {
        csvBytes = await csv.file.arrayBuffer();
      } catch {
        setFileError('The source CSV could not be read.');
        return;
      }
    } else {
      csvBytes = (csv.bytes as Uint8Array).slice().buffer as ArrayBuffer;
    }
    onCompare({
      sheet, csvBytes, hasHeader, sameScopeConfirmed: scope,
      ...(useKeys ? { sourceKeyColumn: srcKey, sheetKeyColumn: sheetKey } : {}),
    });
  };
  const readFile = (f: File) => {
    setFileError(null);
    setCsv(null);
    if (f.size > CSV_MAX_BYTES) { setFileError('The source CSV exceeds the 50 MB file-size limit.'); return; }
    setCsv({ name: f.name, file: f });
  };

  return (
    <form className="compare" onSubmit={(e) => void submit(e)} aria-labelledby="cmp-title" data-testid="compare-form">
      <h2 id="cmp-title"><span aria-hidden="true">✂️ </span>Compare with a source file (CSV)</h2>
      <div className="row">
        <label>Sheet{' '}
          <select value={sheet} onChange={(e) => setSheet(e.target.value)}>
            {sheets.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
          </select>
        </label>
        <label className="file-label">Source CSV{' '}
          <input type="file" accept=".csv,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f); }} data-testid="csv-input" />
        </label>
        {generatedCsv ? (
          <button type="button" className="btn" onClick={() => setCsv({ name: generatedCsv.name, bytes: new TextEncoder().encode(generatedCsv.text) })} data-testid="use-generated-csv">
            Use the replica&rsquo;s generated source CSV
          </button>
        ) : null}
      </div>
      {csv ? <p className="hint">Source: {csv.name}</p> : null}
      {fileError ? <p className="error" role="alert">{fileError}</p> : null}
      <label><input type="checkbox" checked={hasHeader} onChange={(e) => setHasHeader(e.target.checked)} /> The CSV has a header row</label>
      <fieldset>
        <legend>
          <label><input type="checkbox" checked={useKeys} onChange={(e) => setUseKeys(e.target.checked)} data-testid="use-keys" /> Compare by key column (recommended)</label>
        </legend>
        <label>CSV key column (1-based){' '}
          <input type="number" min={1} value={srcKey + 1} disabled={!useKeys} onChange={(e) => setSrcKey(Math.max(0, Number(e.target.value) - 1))} />
        </label>
        <label>Sheet key column{' '}
          <select value={sheetKey} disabled={!useKeys} onChange={(e) => setSheetKey(Number(e.target.value))}>
            {Array.from({ length: Math.min(Math.max((sd?.lastCol ?? 0) + 1, 1), 256) }, (_, c) => (
              <option key={c} value={c}>{colToLetters(c)}</option>
            ))}
          </select>
        </label>
      </fieldset>
      <label className="scope">
        <input type="checkbox" checked={scope} onChange={(e) => setScope(e.target.checked)} data-testid="same-scope" />{' '}
        I confirm both files are meant to contain the same records (same period, filter and population).
      </label>
      <button type="submit" className="btn primary" disabled={!csv || busy} data-testid="run-compare">Compare</button>
      {result ? (
        <p className="compare-result" role="status" data-testid="compare-result">
          {result.blankKeysPresent
            ? 'Key comparison incomplete: blank key values were found. No loss result is available until both key columns are complete.'
            : result.noLossDetected
              ? `No loss detected (${result.method === 'keys' ? 'key multiset comparison' : 'count only'}).`
              : `${result.totalMissing.toLocaleString('en-US')} record(s) missing from the sheet (${result.method === 'keys' ? 'key multiset comparison' : 'count only'}). Inferred cause: ${result.inferredCause.join(' + ')}.`}
          {' '}Source records: {result.sourceRecords.toLocaleString('en-US')}; sheet records: {result.sheetRecords.toLocaleString('en-US')}.
        </p>
      ) : null}
    </form>
  );
}
