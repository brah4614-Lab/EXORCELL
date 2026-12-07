// WorkerClient: lifecycle and request routing for the analysis worker (design.md).
// States: starting -> ready -> busy -> ready; restarting (after cancel or crash); failed.
// - The worker constructor is injected (production: Vite inline worker; tests: a fake).
// - Every instance gets a fresh workerId in `init`; a `ready` with another id is ignored.
// - 10 s ready timeout for both starting and restarting; one automatic retry, then failed.
// - Cancel = terminate + construct a new worker (fresh Blob URL) + wait for ready.
// - A browser error/messageerror at any time is a crash: stale ids, terminate, one restart.
//   The interrupted request is rejected and never replayed automatically.
// - A protocol { kind: 'error' } is a typed result: busy -> ready, no restart.
import type { FromWorker, RequestBody, ResponseMessage, ToWorker } from './protocol.ts';

export type ClientStatus = 'starting' | 'ready' | 'busy' | 'restarting' | 'failed';

export interface ClientState {
  readonly status: ClientStatus;
  /** Reason for the failed state. */
  readonly failure?: string;
  /** Visible inline notice after an automatic recovery (e.g. "the analysis worker crashed"). */
  readonly notice?: string;
  readonly workerId?: string;
}

export class RequestFailed extends Error {
  readonly reason: 'protocol' | 'crash' | 'cancelled' | 'not-ready';
  readonly errorKind?: string;
  constructor(message: string, reason: 'protocol' | 'crash' | 'cancelled' | 'not-ready', errorKind?: string) {
    super(message);
    this.reason = reason;
    this.errorKind = errorKind;
  }
}

export interface WorkerClientOptions {
  readonly readyTimeoutMs?: number;
  readonly newId?: () => string;
}

interface Pending {
  readonly requestId: string;
  readonly resolve: (m: ResponseMessage) => void;
  readonly reject: (e: RequestFailed) => void;
  readonly onProgress?: (stage: string, pct: number) => void;
}

let counter = 0;
const defaultId = () => {
  const c = globalThis.crypto;
  return c && 'randomUUID' in c ? c.randomUUID() : `id-${Date.now()}-${++counter}`;
};

export class WorkerClient {
  readonly #Ctor: new () => Worker;
  readonly #timeoutMs: number;
  readonly #newId: () => string;
  #worker: Worker | null = null;
  #workerId: string | undefined;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #attempt = 0;
  #state: ClientState = { status: 'starting' };
  #pending: Pending | null = null;
  #pendingNotice: string | undefined;
  readonly #listeners = new Set<(s: ClientState) => void>();

  constructor(WorkerCtor: new () => Worker, opts: WorkerClientOptions = {}) {
    this.#Ctor = WorkerCtor;
    this.#timeoutMs = opts.readyTimeoutMs ?? 10_000;
    this.#newId = opts.newId ?? defaultId;
  }

  get state(): ClientState { return this.#state; }

  subscribe(fn: (s: ClientState) => void): () => void {
    this.#listeners.add(fn);
    fn(this.#state);
    return () => this.#listeners.delete(fn);
  }

  /** Starts the first worker. */
  start(): void {
    this.#attempt = 0;
    this.#spawn('starting', undefined);
  }

  /** User-controlled Retry from the failed state: start over with a fresh retry budget. */
  retry(): void {
    if (this.#state.status !== 'failed') return;
    this.#attempt = 0;
    this.#spawn('starting', undefined);
  }

  /** Sends a request; only allowed in the ready state. Resolves with the matching response. */
  request(body: RequestBody, onProgress?: (stage: string, pct: number) => void): Promise<ResponseMessage> {
    if (this.#state.status !== 'ready' || !this.#worker) {
      return Promise.reject(new RequestFailed('The analysis worker is not ready.', 'not-ready'));
    }
    const requestId = this.#newId();
    const worker = this.#worker;
    const workerId = this.#workerId;
    return new Promise<ResponseMessage>((resolve, reject) => {
      this.#pending = { requestId, resolve, reject, onProgress };
      this.#set({ status: 'busy', workerId });
      const msg = { ...body, requestId } as ToWorker;
      const transfer = msg.kind === 'analyze' ? [msg.bytes] : msg.kind === 'compareSource' ? [msg.csvBytes] : [];
      try {
        worker.postMessage(msg, transfer);
      } catch {
        // DataCloneError / transfer-list errors are synchronous: no worker response will arrive.
        // Clear the pending request and restore ready so the UI can retry instead of sticking busy.
        if (this.#worker !== worker || this.#pending?.requestId !== requestId) return;
        const pending = this.#pending;
        this.#pending = null;
        this.#set({ status: 'ready', workerId });
        pending.reject(new RequestFailed('The analysis request could not be sent to the local worker. Retry the analysis.', 'protocol', 'internal-error'));
      }
    });
  }

  /** Cancels any running request immediately by terminating and recreating the worker. */
  cancel(): void {
    if (this.#state.status !== 'busy') return;
    this.#rejectPending(new RequestFailed('Analysis cancelled.', 'cancelled'));
    this.#attempt = 0;
    this.#spawn('restarting', undefined);
  }

  dispose(): void {
    this.#teardown();
    this.#listeners.clear();
  }

  #set(s: ClientState): void {
    this.#state = Object.freeze(s);
    for (const l of this.#listeners) l(this.#state);
  }

  #teardown(): void {
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null; }
    const w = this.#worker;
    this.#worker = null;
    this.#workerId = undefined; // every message from the old instance is now stale
    if (w) {
      w.onmessage = null;
      w.onerror = null;
      w.onmessageerror = null;
      try { w.terminate(); } catch { /* already gone */ }
    }
  }

  #rejectPending(e: RequestFailed): void {
    const p = this.#pending;
    this.#pending = null;
    p?.reject(e);
  }

  #spawn(status: 'starting' | 'restarting', notice: string | undefined): void {
    this.#teardown();
    this.#attempt++;
    this.#pendingNotice = notice;
    const workerId = this.#newId();
    this.#workerId = workerId;
    this.#set({ status, workerId });
    let w: Worker;
    try {
      w = new this.#Ctor();
    } catch (e) {
      this.#startupFailed(`The analysis worker could not be created (${errText(e)}).`, status);
      return;
    }
    this.#worker = w;
    w.onmessage = (ev: MessageEvent<FromWorker>) => this.#onMessage(w, workerId, ev.data);
    w.onerror = (ev: ErrorEvent) => { ev.preventDefault?.(); this.#onCrash(w, `The analysis worker stopped with an error${ev.message ? `: ${ev.message}` : ''}.`); };
    w.onmessageerror = () => this.#onCrash(w, 'The analysis worker sent a message that could not be read.');
    this.#timer = setTimeout(() => {
      if (this.#worker === w && (this.#state.status === 'starting' || this.#state.status === 'restarting')) {
        this.#startupFailed('The analysis worker did not become ready within 10 seconds.', status);
      }
    }, this.#timeoutMs);
    try {
      w.postMessage({ kind: 'init', workerId } satisfies ToWorker);
    } catch (e) {
      this.#startupFailed(`The analysis worker could not be initialized (${errText(e)}).`, status);
    }
  }

  #startupFailed(reason: string, status: 'starting' | 'restarting'): void {
    if (this.#attempt < 2) {
      this.#spawn(status, this.#pendingNotice);
      return;
    }
    this.#teardown();
    this.#set({ status: 'failed', failure: reason });
  }

  #onMessage(w: Worker, workerId: string, msg: FromWorker): void {
    if (w !== this.#worker || workerId !== this.#workerId) return; // stale instance
    if (msg.kind === 'ready') {
      if (msg.workerId !== this.#workerId) return; // foreign ready
      if (this.#state.status !== 'starting' && this.#state.status !== 'restarting') return;
      if (this.#timer) { clearTimeout(this.#timer); this.#timer = null; }
      this.#attempt = 0;
      this.#set({ status: 'ready', workerId, ...(this.#pendingNotice ? { notice: this.#pendingNotice } : {}) });
      this.#pendingNotice = undefined;
      return;
    }
    const p = this.#pending;
    if (!p || msg.requestId !== p.requestId || this.#state.status !== 'busy') return; // stale request
    if (msg.kind === 'progress') { p.onProgress?.(msg.stage, msg.pct); return; }
    this.#pending = null;
    this.#set({ status: 'ready', workerId });
    if (msg.kind === 'error') p.reject(new RequestFailed(msg.message, 'protocol', msg.errorKind));
    else p.resolve(msg);
  }

  #onCrash(w: Worker, reason: string): void {
    if (w !== this.#worker) return;
    const status = this.#state.status;
    if (status === 'starting' || status === 'restarting') {
      this.#startupFailed(reason, status);
      return;
    }
    // Post-ready crash: discard the active request, terminate, one automatic restart.
    this.#rejectPending(new RequestFailed(reason, 'crash'));
    this.#attempt = 1; // exactly one automatic restart; if it fails too -> failed
    this.#spawn('restarting', reason);
  }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
