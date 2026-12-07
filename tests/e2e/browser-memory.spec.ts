// Browser-process memory measurements for representative XLSX/XLS imports (evidence, not a pass/fail budget).
//
// Linux only: samples the renderer/content-process RSS and high-water mark (VmHWM) of the
// browser process(es) hosting the page and its dedicated probe worker. Firefox and WebKit may
// split those contexts across processes, so the measurement sums all matching content processes.
// This is process RSS, not JavaScript heap, total browser/system memory, other OSes, or mobile.
//
// The worker runs the production import gate plus pinned SheetJS 0.20.3 on the same ceiling
// fixtures as the Node probes. The goal is to expose engine-specific memory behavior, not to
// claim that a successful CI sample establishes a universal resource ceiling.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readlinkSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';

test.skip(process.platform !== 'linux', 'browser process sampling uses Linux /proc');
const RUNS = 3;

function rendererPids(browserName: string): Set<number> {
  const pids = new Set<number>();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const cmd = readFileSync(`/proc/${d}/cmdline`, 'utf8');
      if (browserName === 'chromium' && cmd.includes('--type=renderer')) {
        pids.add(Number(d));
        continue;
      }
      if (browserName === 'firefox' && cmd.includes('-contentproc')) {
        pids.add(Number(d));
        continue;
      }
      if (browserName === 'webkit') {
        // Match executable/comm only; scanning the full cmdline would also match the Playwright
        // test runner because its arguments contain the project name "webkit-smoke".
        const exe = readlinkSync(`/proc/${d}/exe`).toLowerCase();
        const comm = readFileSync(`/proc/${d}/comm`, 'utf8').trim().toLowerCase();
        if (exe.includes('webkit') || exe.endsWith('/minibrowser') || comm.includes('webkit') || comm === 'minibrowser') {
          pids.add(Number(d));
        }
      }
    } catch { /* process exited */ }
  }
  return pids;
}

function memMiB(pid: number): { rss: number; hwm: number } {
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  const kib = (key: string) => Number(new RegExp(`${key}:\\s+(\\d+)`).exec(status)?.[1] ?? NaN);
  return { rss: kib('VmRSS') / 1024, hwm: kib('VmHWM') / 1024 };
}

function resetHwm(pid: number): boolean {
  try { writeFileSync(`/proc/${pid}/clear_refs`, '5'); return true; } catch { return false; }
}

async function probeBundle(): Promise<string> {
  const out = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: { entry: resolve('tests/e2e/memory/probeWorker.ts'), formats: ['iife'], name: 'ExorcellMemoryProbe' },
    },
  });
  const outputs = (Array.isArray(out) ? out : [out]) as { output: { type: string; code?: string }[] }[];
  const chunk = outputs.flatMap((item) => item.output).find((candidate) => candidate.type === 'chunk');
  if (!chunk?.code) throw new Error('probe bundle not produced');
  return chunk.code;
}

function fixtures(dir: string): { label: string; name: string; path: string }[] {
  const node = (args: string[]) => execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', ...args], { stdio: 'pipe' });
  const xlsx = join(dir, 'ceiling.xlsx');
  const xls = join(dir, 'ceiling.xls');
  const dense = join(dir, 'dense.xls');
  node(['scripts/k5/sheetjsPhase.ts', 'gen', xlsx]);
  node(['scripts/k5/sheetjsXlsPhase.ts', 'gen', xls]);
  node(['scripts/k5/sheetjsXlsPhase.ts', 'gen-dense', dense]);
  return [
    { label: 'XLSX 99,960 cells / 983,100 dense slots', name: 'ceiling.xlsx', path: xlsx },
    { label: 'XLS 262,144 cells (cell ceiling)', name: 'ceiling.xls', path: xls },
    { label: 'XLS 99,841 cells / 335,360 dense slots', name: 'dense.xls', path: dense },
  ];
}

test('browser memory: renderer/content-process RSS for XLSX/XLS imports at preflight ceilings', async ({ browser, browserName }, testInfo) => {
  test.setTimeout(300_000);
  const code = await probeBundle();
  const dir = mkdtempSync(join(tmpdir(), 'exorcell-browser-mem-'));
  const baseURL = testInfo.project.use.baseURL as string;
  for (const fixture of fixtures(dir)) {
    const b64 = readFileSync(fixture.path).toString('base64');
    for (let run = 1; run <= RUNS; run++) {
      const context = await browser.newContext({ baseURL });
      const page = await context.newPage();
      await page.goto('/');
      await expect(page.getByTestId('worker-status')).toHaveText('Ready', { timeout: 60_000 });
      // Place the bytes and create the probe worker before measuring the baseline.
      await page.evaluate(async ({ code, b64 }) => {
        const workerState = window as unknown as { __probe: Worker; __bytes: ArrayBuffer };
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        workerState.__bytes = bytes.buffer;
        workerState.__probe = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
        await new Promise<void>((resolveReady, rejectReady) => {
          const timeout = window.setTimeout(() => rejectReady(new Error('Probe worker did not become ready within 30 seconds')), 30_000);
          workerState.__probe.onmessage = (event) => {
            if ((event.data as { ready?: boolean; sentinel?: string }).ready
              && (event.data as { sentinel?: string }).sentinel === 'EXORCELL_TEST_ONLY_PROBE_WORKER_SENTINEL_20261207') {
              window.clearTimeout(timeout);
              resolveReady();
            }
          };
          workerState.__probe.onerror = (event) => {
            window.clearTimeout(timeout);
            rejectReady(new Error(`Probe worker failed during startup: ${event.message}`));
          };
        });
      }, { code, b64 });
      await page.waitForTimeout(750);

      const pids = [...rendererPids(browserName)];
      expect(pids.length, `a live ${browserName} content process for the page/worker`).toBeGreaterThan(0);
      const baseline = new Map(pids.map((pid) => [pid, memMiB(pid)]));
      const reset = pids.map(resetHwm).every(Boolean);
      expect(reset, 'reset each content process VmHWM before import').toBe(true);

      const result = await page.evaluate(({ name }) => {
        const workerState = window as unknown as { __probe: Worker; __bytes: ArrayBuffer };
        return new Promise<{ ok: boolean; ms: number; cells?: number; error?: string }>((resolveResult, rejectResult) => {
          const timeout = window.setTimeout(() => rejectResult(new Error('Probe worker did not finish the import within 120 seconds')), 120_000);
          workerState.__probe.onmessage = (event) => {
            window.clearTimeout(timeout);
            resolveResult(event.data);
          };
          workerState.__probe.onerror = (event) => {
            window.clearTimeout(timeout);
            rejectResult(new Error(`Probe worker crashed during import: ${event.message}`));
          };
          workerState.__probe.postMessage({ name, bytes: workerState.__bytes }, [workerState.__bytes]);
        });
      }, { name: fixture.name });
      expect(result.ok, result.error).toBe(true);

      const after = new Map<number, { rss: number; hwm: number }>();
      for (const pid of pids) {
        try { after.set(pid, memMiB(pid)); } catch { /* a process exited; omitted from retained RSS */ }
      }
      const aggregatePeakOverBaselineMiB = pids.reduce((sum, pid) => {
        const before = baseline.get(pid);
        const now = after.get(pid);
        return sum + (before && now ? Math.max(0, now.hwm - before.rss) : 0);
      }, 0);
      const aggregateBaselineRssMiB = [...baseline.values()].reduce((sum, value) => sum + value.rss, 0);
      const aggregatePeakRssMiB = pids.reduce((sum, pid) => sum + (after.get(pid)?.hwm ?? 0), 0);
      const aggregateRetainedRssMiB = [...after.values()].reduce((sum, value) => sum + value.rss, 0);
      const line = {
        browser: browserName, version: browser.version(), os: `${process.platform} ${process.arch}`,
        workload: fixture.label, run, importMs: result.ms, modelCells: result.cells,
        sampledRendererOrBrowserProcesses: pids.length,
        aggregateBaselineRssMiB: Math.round(aggregateBaselineRssMiB),
        aggregatePeakHwmMiB: Math.round(aggregatePeakRssMiB),
        aggregatePeakOverBaselineMiB: Math.round(aggregatePeakOverBaselineMiB),
        aggregateRetainedRssMiB: Math.round(aggregateRetainedRssMiB),
        hwmResetBeforeImport: reset,
      };
      console.log(`BROWSER-MEMORY ${JSON.stringify(line)}`);
      testInfo.annotations.push({ type: 'browser-memory', description: JSON.stringify(line) });
      await context.close();
    }
  }
});
