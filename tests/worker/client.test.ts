// Property 16: worker lifecycle safety, using an injected fake worker constructor.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fc from 'fast-check';
import { WorkerClient, RequestFailed } from '../../src/worker/client.ts';
import type { FromWorker, ToWorker } from '../../src/worker/protocol.ts';

type Behavior = {
  ctorThrows?: boolean;
  /** How the instance answers init. */
  onInit?: 'ready' | 'wrong-id' | 'silent' | 'error' | 'messageerror';
  initPostMessageThrows?: boolean;
};

class FakeWorker {
  static plan: Behavior[] = [];
  static instances: FakeWorker[] = [];
  onmessage: ((ev: MessageEvent<FromWorker>) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  onmessageerror: ((ev: MessageEvent) => void) | null = null;
  terminated = false;
  received: ToWorker[] = [];
  transferLists: Transferable[][] = [];
  readyId: string | null = null;
  throwNextRequest = false;
  behavior: Behavior;
  constructor() {
    this.behavior = FakeWorker.plan.shift() ?? { onInit: 'ready' };
    if (this.behavior.ctorThrows) throw new Error('simulated constructor failure');
    FakeWorker.instances.push(this);
  }
  postMessage(msg: ToWorker, transfer: Transferable[] = []): void {
    if (this.terminated) return;
    if (msg.kind === 'init' && this.behavior.initPostMessageThrows) throw new Error('simulated init postMessage failure');
    if (msg.kind !== 'init' && this.throwNextRequest) {
      this.throwNextRequest = false;
      throw new DOMException('simulated structured-clone failure', 'DataCloneError');
    }
    this.received.push(msg);
    this.transferLists.push(transfer);
    if (msg.kind === 'init') {
      const b = this.behavior.onInit ?? 'ready';
      queueMicrotask(() => {
        if (this.terminated) return;
        if (b === 'ready') { this.readyId = msg.workerId; this.emit({ kind: 'ready', workerId: msg.workerId }); }
        if (b === 'wrong-id') this.emit({ kind: 'ready', workerId: 'someone-else' });
        if (b === 'error') this.onerror?.({ message: 'boom', preventDefault() {} } as unknown as ErrorEvent);
        if (b === 'messageerror') this.onmessageerror?.({} as MessageEvent);
      });
    }
  }
  emit(m: FromWorker): void { this.onmessage?.({ data: m } as MessageEvent<FromWorker>); }
  crash(): void { this.onerror?.({ message: 'crashed', preventDefault() {} } as unknown as ErrorEvent); }
  terminate(): void { this.terminated = true; }
  lastRequestId(): string | undefined {
    const r = [...this.received].reverse().find((m) => m.kind !== 'init') as { requestId?: string } | undefined;
    return r?.requestId;
  }
}

let ids = 0;
const newClient = () => new WorkerClient(FakeWorker as unknown as new () => Worker, { readyTimeoutMs: 10_000, newId: () => `id${++ids}` });
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

beforeEach(() => { vi.useFakeTimers(); FakeWorker.plan = []; FakeWorker.instances = []; });
afterEach(() => { vi.useRealTimers(); });

describe('WorkerClient lifecycle (unit)', () => {
  it('starts, becomes ready only for its own workerId, and answers requests', async () => {
    const c = newClient();
    c.start();
    expect(c.state.status).toBe('starting');
    await flush();
    expect(c.state.status).toBe('ready');
    const w = FakeWorker.instances[0];
    const p = c.request({ kind: 'replica', which: 'rr' });
    expect(c.state.status).toBe('busy');
    const rid = w.lastRequestId()!;
    w.emit({ kind: 'progress', requestId: rid, stage: 's', pct: 10 });
    w.emit({ kind: 'comparison', requestId: 'stale', comparison: {} as never });
    w.emit({ kind: 'comparison', requestId: rid, comparison: { method: 'count' } as never });
    await expect(p).resolves.toMatchObject({ kind: 'comparison' });
    expect(c.state.status).toBe('ready');
  });

  it('routes a reset request and returns to ready after the worker releases its model', async () => {
    const c = newClient();
    c.start();
    await flush();
    const worker = FakeWorker.instances[0];
    const pending = c.request({ kind: 'reset' });
    expect(c.state.status).toBe('busy');
    const requestId = worker.lastRequestId()!;
    worker.emit({ kind: 'reset', requestId });
    await expect(pending).resolves.toMatchObject({ kind: 'reset' });
    expect(c.state.status).toBe('ready');
  });

  it('transfers source CSV bytes to the worker instead of cloning the large input buffer', async () => {
    const c = newClient();
    c.start();
    await flush();
    const bytes = new Uint8Array([65, 44, 66]).buffer;
    const p = c.request({ kind: 'compareSource', sheet: 'S', csvBytes: bytes, hasHeader: true, sameScopeConfirmed: false });
    const w = FakeWorker.instances[0];
    expect(w.transferLists.at(-1)).toEqual([bytes]);
    const rid = w.lastRequestId()!;
    w.emit({ kind: 'comparison', requestId: rid, comparison: { method: 'count', sourceRecords: 0, sheetRecords: 0, totalMissing: 0, totalExtra: 0, noLossDetected: true, inferredCause: [], findings: [] } });
    await expect(p).resolves.toMatchObject({ kind: 'comparison' });
  });

  it('restores ready after synchronous request postMessage failure and accepts the next request', async () => {
    const c = newClient();
    c.start();
    await flush();
    const worker = FakeWorker.instances[0];
    worker.throwNextRequest = true;
    const failed = c.request({ kind: 'replica', which: 'rr' });
    await expect(failed).rejects.toMatchObject({ reason: 'protocol', errorKind: 'internal-error' });
    expect(c.state.status).toBe('ready');
    expect(FakeWorker.instances).toHaveLength(1);

    const next = c.request({ kind: 'replica', which: 'phe' });
    const rid = worker.lastRequestId()!;
    worker.emit({ kind: 'result', requestId: rid, summary: {} as never, findings: [] });
    await expect(next).resolves.toMatchObject({ kind: 'result' });
    expect(c.state.status).toBe('ready');
  });

  it('retries startup when init postMessage throws synchronously', async () => {
    FakeWorker.plan = [{ initPostMessageThrows: true }, { onInit: 'ready' }];
    const c = newClient();
    c.start();
    await flush();
    expect(FakeWorker.instances).toHaveLength(2);
    expect(FakeWorker.instances[0].terminated).toBe(true);
    expect(c.state.status).toBe('ready');
  });

  it('ignores a ready with a foreign workerId and times out to a retry, then fails visibly', async () => {
    FakeWorker.plan = [{ onInit: 'wrong-id' }, { onInit: 'silent' }];
    const c = newClient();
    c.start();
    await flush();
    expect(c.state.status).toBe('starting');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeWorker.instances).toHaveLength(2);
    expect(FakeWorker.instances[0].terminated).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(c.state.status).toBe('failed');
    expect(c.state.failure).toMatch(/10 seconds/);
    FakeWorker.plan = [{ onInit: 'ready' }];
    c.retry();
    await flush();
    expect(c.state.status).toBe('ready');
  });

  it('treats constructor failure as a startup failure (simulated createObjectURL failure)', async () => {
    FakeWorker.plan = [{ ctorThrows: true }, { onInit: 'ready' }];
    const c = newClient();
    c.start();
    await flush();
    expect(c.state.status).toBe('ready');
  });

  it('post-ready crash while busy: rejects the request, restarts once, shows the reason, no replay', async () => {
    const c = newClient();
    c.start();
    await flush();
    const p = c.request({ kind: 'replica', which: 'phe' });
    FakeWorker.instances[0].crash();
    expect(c.state.status).toBe('restarting');
    expect(FakeWorker.instances[0].terminated).toBe(true);
    await expect(p).rejects.toMatchObject({ reason: 'crash' });
    await flush();
    expect(c.state).toMatchObject({ status: 'ready', notice: expect.stringMatching(/crash/) });
    const second = FakeWorker.instances[1];
    expect(second.received.filter((m) => m.kind !== 'init')).toHaveLength(0); // not replayed
  });

  it('post-ready crash with a failing restart ends in failed', async () => {
    const c = newClient();
    FakeWorker.plan = [{ onInit: 'ready' }, { onInit: 'error' }];
    c.start();
    await flush();
    c.request({ kind: 'replica', which: 'rr' }).catch(() => undefined);
    FakeWorker.instances[0].crash();
    await flush();
    expect(c.state.status).toBe('failed');
  });

  it('a protocol error is a typed result: busy -> ready without restart', async () => {
    const c = newClient();
    c.start();
    await flush();
    const p = c.request({ kind: 'previewFix', findingId: 'x' });
    const w = FakeWorker.instances[0];
    w.emit({ kind: 'error', requestId: w.lastRequestId()!, message: 'Unknown finding.' });
    await expect(p).rejects.toBeInstanceOf(RequestFailed);
    expect(c.state.status).toBe('ready');
    expect(FakeWorker.instances).toHaveLength(1);
  });

  it('cancel terminates immediately and recreates the worker; stale messages are dropped', async () => {
    const c = newClient();
    c.start();
    await flush();
    const p = c.request({ kind: 'replica', which: 'phe' });
    const old = FakeWorker.instances[0];
    const rid = old.lastRequestId()!;
    c.cancel();
    await expect(p).rejects.toMatchObject({ reason: 'cancelled' });
    expect(old.terminated).toBe(true);
    old.emit({ kind: 'comparison', requestId: rid, comparison: {} as never }); // late message from old instance
    await flush();
    expect(c.state.status).toBe('ready');
    expect(FakeWorker.instances).toHaveLength(2);
  });

  it('refuses requests before ready', async () => {
    const c = newClient();
    c.start();
    await expect(c.request({ kind: 'replica', which: 'rr' })).rejects.toMatchObject({ reason: 'not-ready' });
  });
});

describe('Property 16: worker lifecycle is safe under any interleaving', () => {
  const step = fc.oneof(
    fc.constant({ t: 'request' as const }),
    fc.constant({ t: 'respond' as const }),
    fc.constant({ t: 'respondStale' as const }),
    fc.constant({ t: 'protocolError' as const }),
    fc.constant({ t: 'crash' as const }),
    fc.constant({ t: 'cancel' as const }),
    fc.constant({ t: 'tick' as const }),
    fc.constant({ t: 'retry' as const }),
  );
  const behavior = fc.constantFrom<Behavior>(
    { onInit: 'ready' }, { onInit: 'ready' }, { onInit: 'ready' }, { onInit: 'wrong-id' }, { onInit: 'silent' },
    { onInit: 'error' }, { onInit: 'messageerror' }, { ctorThrows: true },
  );
  it('only current responses resolve; no request before own ready; never stuck waiting', async () => {
    await fc.assert(fc.asyncProperty(fc.array(behavior, { maxLength: 30 }), fc.array(step, { maxLength: 25 }), async (plan, steps) => {
      vi.clearAllTimers();
      FakeWorker.plan = [...plan];
      FakeWorker.instances = [];
      const c = newClient();
      const resolved: string[] = [];
      let lastId: string | undefined;
      c.start();
      await flush();
      for (const s of steps) {
        const w = FakeWorker.instances[FakeWorker.instances.length - 1];
        switch (s.t) {
          case 'request':
            if (c.state.status === 'ready') {
              c.request({ kind: 'replica', which: 'rr' }).then((m) => resolved.push((m as { requestId: string }).requestId)).catch(() => undefined);
              lastId = w?.lastRequestId();
            }
            break;
          case 'respond': if (w && lastId) w.emit({ kind: 'comparison', requestId: lastId, comparison: {} as never }); break;
          case 'respondStale': if (w) w.emit({ kind: 'comparison', requestId: 'stale-id', comparison: {} as never }); break;
          case 'protocolError': if (w && lastId) w.emit({ kind: 'error', requestId: lastId, message: 'x' }); break;
          case 'crash': if (w && !w.terminated) w.crash(); break;
          case 'cancel': c.cancel(); break;
          case 'tick': await vi.advanceTimersByTimeAsync(10_000); break;
          case 'retry': c.retry(); break;
        }
        await flush();
        // (b) every non-init message went to a worker after that worker's own ready.
        for (const inst of FakeWorker.instances) {
          const firstReq = inst.received.findIndex((m) => m.kind !== 'init');
          if (firstReq >= 0) expect(inst.readyId).not.toBeNull();
        }
      }
      // (a) only responses carrying a real request id ever resolved.
      for (const r of resolved) expect(r).not.toBe('stale-id');
      // (d) no indefinite wait: after enough time any startup ends in ready or failed.
      await vi.advanceTimersByTimeAsync(30_000);
      await flush();
      expect(['ready', 'failed', 'busy']).toContain(c.state.status);
      c.dispose();
    }), { numRuns: 300 });
  });
});
