// Stage-A gate for XLSX: nothing reaches SheetJS until every check here passes.
// 1. Independent structure preflight (zipStructure.ts): EOCD, ZIP64, limits, local headers,
//    data descriptors, occupied ranges, names.
// 2. zip.js (native core, no web workers) in strict mode: each regular entry is inflated
//    sequentially into a bounded WritableStream that counts bytes, aborts on budget
//    exceedance, verifies CRC-32 and overlap, and keeps no payload except the four small OOXML
//    manifest parts needed for semantic validation ([Content_Types].xml, _rels/.rels,
//    xl/workbook.xml, xl/_rels/workbook.xml.rels), capped at 1 MB each and 4 MB in total.
//    Cancellation is observed inside the write path (every inflated chunk), not only between
//    entries, and is reported as ImportCancelled, never as archive corruption.
import { ZipReader, Uint8ArrayReader, configure } from '@zip.js/zip.js/lib/zip-core-native.js';
import { FILE_LIMITS, ImportCancelled, InvalidArchive, LimitExceeded, UnsupportedFile } from './limits.ts';
import { normalizeEntryName } from './zipNames.ts';
import { preflightZip, type ZipStructure } from './zipStructure.ts';
import { WorkbookXmlBudget, type PackageScan, type WorksheetXmlBudget } from './sheetBudget.ts';

/**
 * zip.js feeds the (browser-native) DecompressionStream one chunk of COMPRESSED data at a time, and one
 * input chunk can expand by up to ~1032x (deflate's maximum ratio) before back-pressure applies. The
 * default 256 KiB chunk therefore allows a ~270 MB burst; 16 KiB bounds the burst to ~17 MB. Measured in
 * Chromium (docs/k5-memory-evidence.md): 200 MB of zeros peaked +359 MiB at 256 KiB and +111 MiB at 16 KiB.
 */
export const INFLATE_CHUNK_BYTES = 16 * 1024;
configure({ useWebWorkers: false, chunkSize: INFLATE_CHUNK_BYTES });

/** Parts every XLSX package must contain; checked from the central directory before any inflation. */
export const REQUIRED_XLSX_PARTS = ['[content_types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels'];

const MANIFEST_PARTS = new Set(['[content_types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/workbook.xml']);
/** Per-part cap on a retained manifest part (declared and actual size). */
export const MANIFEST_MAX = 1024 * 1024;
/** Aggregate cap on all retained manifest parts. */
export const MANIFEST_TOTAL_MAX = MANIFEST_PARTS.size * MANIFEST_MAX;

export interface StageAResult {
  readonly structure: ZipStructure;
  /** Decoded text of [Content_Types].xml, _rels/.rels, xl/workbook.xml and xl/_rels/workbook.xml.rels, when present (normalized name -> text). */
  readonly manifests: ReadonlyMap<string, string>;
  /** Decompressed bytes kept after Stage A: only the four small OOXML manifest parts (each <= 1 MB, <= 4 MB total). */
  readonly retainedPayloadBytes: number;
  readonly actualTotalBytes: number;
  /** Worksheet XML cell counts and dense-array bounds established before SheetJS. */
  readonly worksheetBudgets: ReadonlyMap<string, WorksheetXmlBudget>;
  /** Which parts were XML-scanned or opaque, plus relationships and drawing references seen by the scan. */
  readonly packageScan: PackageScan;
}

class BudgetExceeded extends Error {
  readonly limit: 'entry-actual-size' | 'total-actual-size';
  readonly value: number;
  readonly max: number;
  constructor(limit: 'entry-actual-size' | 'total-actual-size', value: number, max: number) {
    super(limit);
    this.limit = limit;
    this.value = value;
    this.max = max;
  }
}

export interface StageAOptions {
  /** Observed between entries AND on every inflated chunk; abort yields ImportCancelled. */
  readonly signal?: AbortSignal;
  /** Test hook: called after each inflated chunk is accounted, with the entry name and its bytes so far. */
  readonly onChunk?: (entryName: string, entryBytes: number) => void;
  /** Test hook: lower (never raise) the actual-byte budgets to exercise the streaming abort. */
  readonly lowerActualBudget?: { readonly entry?: number; readonly total?: number };
}

/**
 * zip.js's native core silently falls back to a bundled pure-JS inflater when the browser has no
 * DecompressionStream('deflate-raw'). That path is not covered by the memory measurements above, so
 * Stage A refuses to use it: any deflated entry in such a browser is an explicit, typed rejection.
 */
function requireNativeInflate(): void {
  const DS = (globalThis as { DecompressionStream?: new (format: string) => unknown }).DecompressionStream;
  try {
    if (typeof DS === 'function') { new DS('deflate-raw'); return; }
  } catch { /* unsupported format: fall through to the rejection */ }
  throw new UnsupportedFile('This browser cannot safely unpack compressed workbook files (DecompressionStream is unavailable), so the file was not analyzed.');
}

export async function stageA(bytes: Uint8Array, opts: StageAOptions = {}): Promise<StageAResult> {
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new LimitExceeded('A', 'file-size', bytes.length, FILE_LIMITS.maxFileBytes);
  if (opts.signal?.aborted) throw new ImportCancelled();
  const structure = preflightZip(bytes);
  // A ZIP that is not an XLSX package is reported as unsupported before its entries are inflated
  // and XML-scanned (every non-opaque part is scanned, so e.g. a readme.txt would otherwise fail as XML).
  const names = new Set(structure.entries.filter((e) => !e.isDirectory).map((e) => e.normalizedName));
  const missing = REQUIRED_XLSX_PARTS.filter((n) => !names.has(n));
  if (missing.length) throw new UnsupportedFile(`This ZIP file is not an Excel workbook (missing ${missing.join(', ')}).`);
  if (structure.entries.some((e) => e.method !== 0)) requireNativeInflate();

  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  let entries;
  try {
    if (opts.signal?.aborted) throw new ImportCancelled();
    entries = await reader.getEntries({
      strictness: 'strict',
      filenameValidation: 'strict',
      checkAmbiguity: true,
      normalizeFilename: (name: string) => normalizeEntryName(name),
    });
  } catch (e) {
    if (e instanceof ImportCancelled) throw e;
    throw new InvalidArchive('archive rejected by strict ZIP validation', errText(e));
  }
  if (entries.length !== structure.entries.length) {
    throw new InvalidArchive('entry count mismatch', `${entries.length} vs ${structure.entries.length}`);
  }
  // zip.js reports names after our normalizeFilename callback, so match on the normalized form.
  const byName = new Map(structure.entries.map((e) => [e.normalizedName, e]));
  const manifests = new Map<string, string>();
  const entryBudget = Math.min(FILE_LIMITS.maxEntryUncompressedBytes, opts.lowerActualBudget?.entry ?? Infinity);
  const totalBudget = Math.min(FILE_LIMITS.maxTotalUncompressedBytes, opts.lowerActualBudget?.total ?? Infinity);
  let total = 0;
  let retained = 0;
  const workbookXmlBudget = new WorkbookXmlBudget();
  try {
    for (const entry of entries) {
      if (opts.signal?.aborted) throw new ImportCancelled();
      const info = byName.get(entry.filename);
      if (!info) throw new InvalidArchive('entry name mismatch', JSON.stringify(entry.filename));
      if (entry.directory) {
        if (!info.isDirectory) throw new InvalidArchive('directory flag mismatch', JSON.stringify(entry.filename));
        continue;
      }
      if (entry.compressedSize !== info.compressedSize || entry.uncompressedSize !== info.uncompressedSize) {
        throw new InvalidArchive('declared size mismatch', JSON.stringify(entry.filename));
      }
      const worksheetScanner = workbookXmlBudget.begin(info.normalizedName, info.uncompressedSize);
      const isManifest = MANIFEST_PARTS.has(info.normalizedName);
      if (isManifest && info.uncompressedSize > MANIFEST_MAX) {
        throw new InvalidArchive('manifest part too large', `${JSON.stringify(info.name)} exceeds ${MANIFEST_MAX} bytes`);
      }
      const keep = isManifest;
      if (keep && retained + info.uncompressedSize > MANIFEST_TOTAL_MAX) {
        throw new InvalidArchive('manifest parts too large', `aggregate exceeds ${MANIFEST_TOTAL_MAX} bytes`);
      }
      // Exactly the declared size (<= 1 MB), filled in place: no chunk list, no concatenation copy.
      const kept = keep ? new Uint8Array(info.uncompressedSize) : null;
      let entryBytes = 0;
      let worksheetError: unknown = null;
      const writable = new WritableStream<Uint8Array>({
        write(chunk) {
          if (opts.signal?.aborted) throw new ImportCancelled();
          entryBytes += chunk.length;
          total += chunk.length;
          if (entryBytes > entryBudget) throw new BudgetExceeded('entry-actual-size', entryBytes, entryBudget);
          if (total > totalBudget) throw new BudgetExceeded('total-actual-size', total, totalBudget);
          if (entryBytes > info.uncompressedSize) {
            throw new InvalidArchive('decompressed size exceeds declared size', JSON.stringify(info.name));
          }
          try { worksheetScanner?.write(chunk); } catch (error) { worksheetError = error; throw error; }
          if (kept) kept.set(chunk, entryBytes - chunk.length);
          opts.onChunk?.(info.name, entryBytes);
        },
      });
      try {
        await entry.getData!({ writable }, {
          useWebWorkers: false,
          strictness: 'strict',
          checkCrc32: true,
          checkOverlappingEntry: true,
          ...(opts.signal ? { signal: opts.signal } : {}),
        });
      } catch (e) {
        if (worksheetError instanceof LimitExceeded || worksheetError instanceof InvalidArchive) throw worksheetError;
        if (findCause(e, ImportCancelled) || opts.signal?.aborted) throw new ImportCancelled();
        const budget = findCause(e, BudgetExceeded);
        if (budget) throw new LimitExceeded('A', budget.limit, budget.value, budget.max);
        const resourceLimit = findCause(e, LimitExceeded);
        if (resourceLimit) throw resourceLimit;
        const invalid = findCause(e, InvalidArchive);
        if (invalid) throw invalid;
        throw new InvalidArchive('corrupt entry data', `${JSON.stringify(info.name)}: ${errText(e)}`);
      }
      if (entryBytes !== info.uncompressedSize) {
        throw new InvalidArchive('decompressed size differs from declared size', JSON.stringify(info.name));
      }
      workbookXmlBudget.finish(info.normalizedName, worksheetScanner);
      if (kept) { manifests.set(info.normalizedName, decodeUtf8(kept, info.name)); retained += entryBytes; }
    }
  } finally {
    await reader.close().catch(() => undefined);
  }
  return Object.freeze({
    structure, manifests, retainedPayloadBytes: retained, actualTotalBytes: total,
    worksheetBudgets: workbookXmlBudget.worksheetBudgets,
    packageScan: workbookXmlBudget.packageScan,
  });
}

function decodeUtf8(bytes: Uint8Array, name: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new InvalidArchive('manifest part is not valid UTF-8', JSON.stringify(name));
  }
}

function findCause<T>(e: unknown, cls: new (...a: never[]) => T): T | null {
  let cur: unknown = e;
  for (let i = 0; i < 6 && cur; i++) {
    if (cur instanceof cls) return cur;
    cur = (cur as { cause?: unknown }).cause;
  }
  return null;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
