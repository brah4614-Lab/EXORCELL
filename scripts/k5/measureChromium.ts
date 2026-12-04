/// <reference lib="dom" />
// K5 worst-case memory measurement in real Chromium (Playwright's headless shell), running the
// production-compiled Stage A inside a dedicated Worker. Memory = sum of /proc RSS of every
// Chromium process started by this run (sampled every 20 ms) plus each process's VmHWM at the end.
// Usage: node scripts/k5/measureChromium.ts <fixtureDir>
import { createServer } from 'node:http';
import { readFileSync, readdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { build } from 'vite';
import { chromium } from '@playwright/test';

const mib = (n: number) => Math.round((n / 1048576) * 10) / 10;
const only = process.env.K5_ONLY?.split(',');
const dir = resolve(process.argv[2] ?? 'k5mem');
const out = mkdtempSync(join(tmpdir(), 'k5harness-'));
await build({
  configFile: false, logLevel: 'silent',
  build: { outDir: out, emptyOutDir: true, minify: true, target: 'es2022', lib: { entry: resolve('scripts/k5/chromiumHarness.ts'), formats: ['iife'], name: 'H', fileName: () => 'harness.js' } },
});
const harness = readFileSync(join(out, 'harness.js'));

const server = createServer((req, res) => {
  const url = decodeURIComponent((req.url ?? '/').slice(1));
  if (url === '' ) { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>k5</title>'); return; }
  if (url === 'harness.js') { res.setHeader('content-type', 'text/javascript'); res.end(harness); return; }
  try { res.end(readFileSync(join(dir, url))); } catch { res.statusCode = 404; res.end(); }
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as { port: number }).port;

/** PIDs of this run's Chromium processes: all descendants of `root`. */
function tree(root: number): number[] {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map<number, number[]>();
  for (const [p, pp] of rows) kids.set(pp, [...(kids.get(pp) ?? []), p]);
  const all = [root]; for (let i = 0; i < all.length; i++) all.push(...(kids.get(all[i]) ?? []));
  return all;
}
const proc = (pid: number, key: string): number => {
  try { const m = readFileSync(`/proc/${pid}/status`, 'utf8').match(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm')); return m ? Number(m[1]) * 1024 : 0; } catch { return 0; }
};
const sumRss = (pids: number[]) => pids.reduce((a, p) => a + proc(p, 'VmRSS'), 0);

console.log(`chromium ${chromium.name()} (Playwright @playwright/test), ${process.platform}/${process.arch}`);
for (const f of readdirSync(dir).filter((x) => x.endsWith('.xlsx') && (!only || only.some((o) => x.startsWith(o)))).sort()) {
  const browser = await chromium.launch();
  const version = browser.version();
  const ppid = (await new Promise<number>((r) => {
    // The browser process is the newest child of this process whose command is a chromium binary.
    const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' }).split('\n').filter((l) => /chrom/i.test(l) && !/--type=/.test(l));
    r(Number(rows[0]?.trim().split(/\s+/)[0]));
  }));
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.evaluate(() => {
    const w = new Worker('/harness.js');
    (window as unknown as { __w: Worker; __msg: Promise<unknown> }).__w = w;
  });
  const next = () => page.evaluate(() => new Promise((res) => { (window as unknown as { __w: Worker }).__w.addEventListener('message', (e) => res(e.data), { once: true }); }));
  const loadedP = next();
  await page.evaluate(([u, c]) => (window as unknown as { __w: Worker }).__w.postMessage({ kind: 'load', url: `/${u}`, chunkSize: Number(c) || undefined }), [encodeURIComponent(f), process.env.K5_CHUNK ?? '']);
  const loaded = await loadedP as { bytes: number };
  await page.waitForTimeout(1500);
  const pids = tree(ppid);
  const base = sumRss(pids);
  let peak = base; let alive = true;
  const sampler = (async () => { while (alive) { peak = Math.max(peak, sumRss(tree(ppid))); await new Promise((r) => setTimeout(r, 20)); } })();
  const doneP = next();
  await page.evaluate(() => (window as unknown as { __w: Worker }).__w.postMessage({ kind: 'go' }));
  const done = await doneP;
  alive = false; await sampler;
  const hwm = Math.max(...tree(ppid).map((p) => proc(p, 'VmHWM')));
  console.log(JSON.stringify({ file: f, fileBytes: loaded.bytes, chromium: version, chunkSize: process.env.K5_CHUNK ?? 'production (guards.ts INFLATE_CHUNK_BYTES)', baseTotalRssMiB: mib(base), peakTotalRssMiB: mib(peak), peakOverBaseMiB: mib(peak - base), largestProcessHwmMiB: mib(hwm), result: done }));
  await browser.close();
}
server.close();
