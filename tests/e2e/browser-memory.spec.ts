// Chromium memory measurement for representative XLSX/XLS imports (evidence, not a pass/fail budget).
//
// What is measured: the operating-system resident set (VmRSS) and its high-water mark (VmHWM) of the
// Chromium renderer process that hosts the page and its dedicated worker, read from /proc on the
// Linux runner. The worker runs the production import gate plus SheetJS 0.20.3 (bundled here with
// Vite, like the app worker) on the same ceiling fixtures the Node probes use (scripts/k5). This is
// browser-process memory: it is neither a JavaScript-heap figure nor comparable 1:1 with Node RSS.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'vite';

test.skip(({ browserName }) => browserName !== 'chromium', 'Chromium-only measurement');
test.skip(process.platform !== 'linux', 'reads /proc on the Linux runner');

const RUNS = 3;

function rendererPids(): Set<number> {
  const pids = new Set<number>();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const cmd = readFileSync(`/proc/${d}/cmdline`, 'utf8');
      if (cmd.includes('--type=renderer')) pids.add(Number(d));
    } catch { /* process exited */ }
  }
  return pids;
}

function memMiB(pid: number): { rss: number; hwm: number } {
  const s = readFileSync(`/proc/${pid}/status`, 'utf8');
  const kib = (k: string) => Number(new RegExp(`${k}:\\s+(\\d+)`).exec(s)?.[1] ?? NaN);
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
  const chunk = outputs.flatMap((o) => o.output).find((c) => c.type === 'chunk');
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

test('browser memory: Chromium renderer RSS for XLSX/XLS imports at the preflight ceilings', async ({ browser, browserName }, testInfo) => {
  test.setTimeout(900_000);
  const code = await probeBundle();
  const dir = mkdtempSync(join(tmpdir(), 'exorcell-browser-mem-'));
  const baseURL = testInfo.project.use.baseURL as string;
  for (const fx of fixtures(dir)) {
    const b64 = readFileSync(fx.path).toString('base64');
    for (let run = 1; run <= RUNS; run++) {
      const before = rendererPids();
      const context = await browser.newContext({ baseURL });
      const page = await context.newPage();
      await page.goto('/');
      await expect(page.getByTestId('worker-status')).toHaveText('Ready', { timeout: 60_000 });
      // Bytes and the probe worker are in place before the baseline is read.
      await page.evaluate(async ({ code, b64 }) => {
        const w = window as unknown as { __probe: Worker; __bytes: ArrayBuffer };
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        w.__bytes = bytes.buffer;
        w.__probe = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
        await new Promise<void>((ok) => { w.__probe.onmessage = (e) => { if ((e.data as { ready?: boolean }).ready) ok(); }; });
      }, { code, b64 });
      const pids = [...rendererPids()].filter((p) => !before.has(p));
      expect(pids.length, 'a new renderer process for the page').toBeGreaterThan(0);
      await page.waitForTimeout(500);
      const baseline = new Map(pids.map((p) => [p, memMiB(p)]));
      const reset = pids.map(resetHwm).every(Boolean);
      const result = await page.evaluate(({ name }) => {
        const w = window as unknown as { __probe: Worker; __bytes: ArrayBuffer };
        return new Promise<{ ok: boolean; ms: number; cells?: number; error?: string }>((ok) => {
          w.__probe.onmessage = (e) => ok(e.data);
          w.__probe.postMessage({ name, bytes: w.__bytes }, [w.__bytes]);
        });
      }, { name: fx.name });
      expect(result.ok, result.error).toBe(true);
      const after = new Map(pids.map((p) => [p, memMiB(p)]));
      const pid = pids.reduce((a, b) => (after.get(b)!.hwm - baseline.get(b)!.rss > after.get(a)!.hwm - baseline.get(a)!.rss ? b : a));
      const line = {
        browser: browserName, version: browser.version(), os: `${process.platform} ${process.arch}`,
        workload: fx.label, run, importMs: result.ms, modelCells: result.cells, rendererPid: pid,
        baselineRssMiB: Math.round(baseline.get(pid)!.rss), peakHwmMiB: Math.round(after.get(pid)!.hwm),
        peakOverBaselineMiB: Math.round(after.get(pid)!.hwm - baseline.get(pid)!.rss),
        retainedRssMiB: Math.round(after.get(pid)!.rss), hwmResetBeforeImport: reset,
      };
      console.log(`BROWSER-MEMORY ${JSON.stringify(line)}`);
      testInfo.annotations.push({ type: 'browser-memory', description: JSON.stringify(line) });
      await context.close();
    }
  }
});
