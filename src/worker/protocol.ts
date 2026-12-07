// Worker protocol (design.md). `init`/`ready` carry workerId only; every other message
// carries requestId. Extensions to the design's list: `replica` (generate an illustrative
// replica inside the worker, then analyze it) and the `comparison` response.
import type { SheetCalibration } from '../core/evaluator/calibration.ts';
import type { CellChange, FixPreviewResult } from '../detectors/fixPreview.ts';
import type { CompareMethod } from '../detectors/truncation.ts';
import type { ContainerType } from '../core/model.ts';
import type { Finding } from '../findings/types.ts';

export type ReplicaId = 'rr' | 'phe';

export interface SheetData {
  readonly name: string;
  readonly lastRow: number;
  readonly lastCol: number;
  /** Parallel arrays: one entry per stored cell. */
  readonly rows: Int32Array;
  readonly cols: Int32Array;
  readonly display: string[];
  readonly formulas: (string | null)[];
  readonly unsupported: (string | null)[];
}

export interface ModelSummary {
  readonly fileName: string;
  readonly container: ContainerType;
  readonly sha256: string;
  readonly sheets: readonly SheetData[];
  readonly calibration: readonly SheetCalibration[];
  readonly zipEntries?: number;
  readonly decompressedBytes?: number;
  readonly timings: Readonly<Record<string, number>>;
}

export interface DownloadFile { readonly name: string; readonly mime: string; readonly bytes: Uint8Array }

export type ToWorker =
  | { kind: 'init'; workerId: string }
  | ({ requestId: string } & (
    | { kind: 'analyze'; fileName: string; bytes: ArrayBuffer }
    | { kind: 'replica'; which: ReplicaId }
    | { kind: 'compareSource'; sheet: string; csvBytes: ArrayBuffer; hasHeader: boolean; sourceKeyColumn?: number; sheetKeyColumn?: number; sameScopeConfirmed: boolean }
    | { kind: 'previewFix'; findingId: string }
    | { kind: 'reset' }
  ));

export interface ComparisonResult {
  readonly method: CompareMethod;
  readonly sourceRecords: number;
  readonly sheetRecords: number;
  readonly totalMissing: number;
  readonly totalExtra: number;
  readonly noLossDetected: boolean;
  /** True when blank keys prevented a complete multiset comparison. */
  readonly blankKeysPresent?: boolean;
  readonly inferredCause: readonly string[];
  readonly findings: readonly Finding[];
}

export type FromWorker =
  | { kind: 'ready'; workerId: string }
  | ({ requestId: string } & (
    | { kind: 'progress'; stage: string; pct: number }
    | { kind: 'result'; summary: ModelSummary; findings: Finding[]; files?: DownloadFile[]; csvText?: string }
    | { kind: 'preview'; findingId: string; changes: readonly CellChange[]; result: FixPreviewResult }
    | { kind: 'comparison'; comparison: ComparisonResult }
    | { kind: 'reset' }
    | { kind: 'error'; message: string; errorKind?: string }
  ));

export type RequestBody = Extract<ToWorker, { requestId: string }> extends infer R
  ? R extends { requestId: string } ? Omit<R, 'requestId'> : never : never;

export type ResponseMessage = Exclude<Extract<FromWorker, { requestId: string }>, { kind: 'progress' } | { kind: 'error' }>;
