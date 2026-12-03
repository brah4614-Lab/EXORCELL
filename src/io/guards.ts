// Stage-A gate for XLSX: nothing reaches SheetJS until every check here passes.
// 1. Independent structure preflight (zipStructure.ts): EOCD, ZIP64, limits, local headers,
//    data descriptors, occupied ranges, names.
// 2. zip.js (native core, no web workers) in strict mode: each regular entry is inflated
//    sequentially into a bounded WritableStream that counts bytes, aborts on budget
//    exceedance, verifies CRC-32 and overlap, and keeps no payload (except two small OOXML
//    manifest parts needed for classification, capped at 1 MB each).
import { ZipReader, Uint8ArrayReader, configure } from '@zip.js/zip.js/lib/zip-core-native.js';
import { FILE_LIMITS, InvalidArchive, LimitExceeded } from './limits.ts';
import { normalizeEntryName } from './zipNames.ts';
import { preflightZip, type ZipStructure } from './zipStructure.ts';

configure({ useWebWorkers: false });

const MANIFEST_PARTS = new Set(['[content_types].xml', 'xl/_rels/workbook.xml.rels', 'xl/workbook.xml']);
const MANIFEST_MAX = 1024 * 1024;

export interface StageAResult {
  readonly structure: ZipStructure;
  /** Decoded text of [Content_Types].xml, xl/workbook.xml and its .rels, when present (normalized name -> text). */
  readonly manifests: ReadonlyMap<string, string>;
  /** Decompressed bytes kept after Stage A: only the small OOXML manifest parts (each <= 1 MB). */
  readonly retainedPayloadBytes: number;
  readonly actualTotalBytes: number;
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
  /** Called between entries so a caller can abort (e.g. on cancellation). */
  readonly signal?: AbortSignal;
  /** Test hook: lower (never raise) the actual-byte budgets to exercise the streaming abort. */
  readonly lowerActualBudget?: { readonly entry?: number; readonly total?: number };
}

export async function stageA(bytes: Uint8Array, opts: StageAOptions = {}): Promise<StageAResult> {
  if (bytes.length > FILE_LIMITS.maxFileBytes) throw new LimitExceeded('A', 'file-size', bytes.length, FILE_LIMITS.maxFileBytes);
  const structure = preflightZip(bytes);

  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false });
  let entries;
  try {
    entries = await reader.getEntries({
      strictness: 'strict',
      filenameValidation: 'strict',
      checkAmbiguity: true,
      normalizeFilename: (name: string) => normalizeEntryName(name),
    });
  } catch (e) {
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
  try {
    for (const entry of entries) {
      if (opts.signal?.aborted) throw new InvalidArchive('import cancelled');
      const info = byName.get(entry.filename);
      if (!info) throw new InvalidArchive('entry name mismatch', JSON.stringify(entry.filename));
      if (entry.directory) {
        if (!info.isDirectory) throw new InvalidArchive('directory flag mismatch', JSON.stringify(entry.filename));
        continue;
      }
      if (entry.compressedSize !== info.compressedSize || entry.uncompressedSize !== info.uncompressedSize) {
        throw new InvalidArchive('declared size mismatch', JSON.stringify(entry.filename));
      }
      const keep = MANIFEST_PARTS.has(info.normalizedName) && info.uncompressedSize <= MANIFEST_MAX;
      const kept: Uint8Array[] = [];
      let entryBytes = 0;
      const writable = new WritableStream<Uint8Array>({
        write(chunk) {
          entryBytes += chunk.length;
          total += chunk.length;
          if (entryBytes > entryBudget) throw new BudgetExceeded('entry-actual-size', entryBytes, entryBudget);
          if (total > totalBudget) throw new BudgetExceeded('total-actual-size', total, totalBudget);
          if (entryBytes > info.uncompressedSize) {
            throw new InvalidArchive('decompressed size exceeds declared size', JSON.stringify(info.name));
          }
          if (keep) kept.push(chunk.slice());
        },
      });
      try {
        await entry.getData!({ writable }, {
          useWebWorkers: false,
          strictness: 'strict',
          checkCrc32: true,
          checkOverlappingEntry: true,
        });
      } catch (e) {
        const budget = findCause(e, BudgetExceeded);
        if (budget) throw new LimitExceeded('A', budget.limit, budget.value, budget.max);
        const invalid = findCause(e, InvalidArchive);
        if (invalid) throw invalid;
        throw new InvalidArchive('corrupt entry data', `${JSON.stringify(info.name)}: ${errText(e)}`);
      }
      if (entryBytes !== info.uncompressedSize) {
        throw new InvalidArchive('decompressed size differs from declared size', JSON.stringify(info.name));
      }
      if (keep) { manifests.set(info.normalizedName, decodeUtf8(kept, entryBytes)); retained += entryBytes; }
    }
  } finally {
    await reader.close().catch(() => undefined);
  }
  return Object.freeze({ structure, manifests, retainedPayloadBytes: retained, actualTotalBytes: total });
}

function decodeUtf8(chunks: Uint8Array[], size: number): string {
  const all = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) { all.set(c, o); o += c.length; }
  return new TextDecoder('utf-8').decode(all);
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
