// Property 13: no network at unit level. The browser-level guarantee is the Playwright suite.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fc from 'fast-check';
import { importWorkbook } from '../../src/io/importWorkbook.ts';
import { runDetectors } from '../../src/detectors/index.ts';
import { previewFix } from '../../src/detectors/fixPreview.ts';
import { compareSource } from '../../src/detectors/truncation.ts';
import { calibrate } from '../../src/core/evaluator/calibration.ts';
import { addr } from '../../src/core/a1.ts';
import { buildZip, minimalXlsxEntries } from '../io/zipBuilder.ts';

afterEach(() => vi.unstubAllGlobals());

describe('Property 13: no network APIs are used during analysis', () => {
  it('fetch, XMLHttpRequest, WebSocket and sendBeacon record zero calls', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', (...a: unknown[]) => { calls.push(`fetch ${String(a[0])}`); throw new Error('network'); });
    vi.stubGlobal('XMLHttpRequest', class { constructor() { calls.push('xhr'); } });
    vi.stubGlobal('WebSocket', class { constructor() { calls.push('ws'); } });
    vi.stubGlobal('navigator', { sendBeacon: () => { calls.push('beacon'); return true; } });
    const zip = buildZip(minimalXlsxEntries());
    await fc.assert(fc.asyncProperty(
      fc.array(fc.tuple(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 0, max: 4 }), fc.integer({ min: -9, max: 99 })), { maxLength: 60 }),
      async (cells) => {
        const data: { t: string; v: number; f?: string }[][] = [];
        for (const [r, c, v] of cells) { (data[r] ??= [])[c] = { t: 'n', v }; }
        data[22] = [{ t: 'n', v: 0, f: 'SUM(A1:A10)' }];
        const fake = { read: () => ({ SheetNames: ['S'], Sheets: { S: { '!data': data } } }) };
        const { model } = await importWorkbook('n.xlsx', zip, fake, { trustedInAppReplica: true });
        calibrate(model, addr);
        for (const f of runDetectors(model)) if (f.suggestedFix) previewFix(model, f);
        compareSource(model, { sheet: 'S', csvRows: [['k'], ['1'], ['2']], hasHeader: true, sourceKeyColumn: 0, sheetKeyColumn: 0, sameScopeConfirmed: true });
      },
    ), { numRuns: 50 });
    expect(calls).toEqual([]);
  });
});
