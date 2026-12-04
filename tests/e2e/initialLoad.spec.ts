// K5: initial-load network audit. Records every request from navigation start (not only after
// "ready") through worker-ready and proves that only the expected same-origin build assets are
// fetched: no WASM, no worker script file, no cross-origin or fetch/XHR/WebSocket traffic.
import { test, expect, type Page, type Request } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cspViolations, gotoReady, installCspRecorder } from './fixtures.ts';

const ORIGIN = 'http://127.0.0.1:4173';
const DIST = join(process.cwd(), 'dist');

interface Seen { url: string; type: string; status?: number; contentType?: string }

function listen(page: Page): { seen: Seen[]; workers: string[] } {
  const seen: Seen[] = [];
  const workers: string[] = [];
  page.context().on('request', (r: Request) => { seen.push({ url: r.url(), type: r.resourceType() }); });
  page.context().on('response', (res) => {
    const e = seen.find((s) => s.url === res.url() && s.status === undefined);
    if (e) { e.status = res.status(); e.contentType = res.headers()['content-type']; }
  });
  page.on('worker', (w) => workers.push(w.url()));
  return { seen, workers };
}

/** Assets the built index.html itself references (script/link tags), as same-origin paths. */
function expectedAssetPaths(): string[] {
  const html = readFileSync(join(DIST, 'index.html'), 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  return refs.map((r) => `/${r.replace(/^\.\//, '')}`).sort();
}

test('initial load: only expected same-origin build assets, no WASM and no worker asset, from navigation start', async ({ page }) => {
  await installCspRecorder(page);
  const { seen, workers } = listen(page);
  await page.goto('/');
  await expect(page.getByTestId('worker-status')).toHaveText('Ready', { timeout: 60_000 });
  await page.waitForTimeout(1500); // settle: catch anything issued shortly after ready

  const network = seen.filter((s) => !s.url.startsWith('blob:') && !s.url.startsWith('data:'));
  test.info().annotations.push({ type: 'initial-load-requests', description: JSON.stringify(seen) });
  test.info().annotations.push({ type: 'workers', description: JSON.stringify(workers) });

  // 1. Same origin only.
  expect(network.filter((s) => !s.url.startsWith(`${ORIGIN}/`)), 'cross-origin requests').toEqual([]);
  // 2. Exactly the document plus the assets index.html references, each present in dist/.
  const paths = [...new Set(network.map((s) => new URL(s.url).pathname))].sort();
  const allowed = ['/', ...expectedAssetPaths()].sort();
  expect(paths).toEqual(allowed);
  const files = new Set(readdirSync(join(DIST, 'assets')).map((f) => `/assets/${f}`));
  for (const p of paths.filter((x) => x !== '/')) expect(files.has(p), `${p} exists in dist/assets`).toBe(true);
  // 3. No WASM and no worker script file anywhere, whatever the extension or content type.
  expect(network.filter((s) => /\.(wasm|wasm\.js)(\?|$)/i.test(s.url) || /wasm/i.test(s.contentType ?? '')), 'WASM').toEqual([]);
  expect(network.filter((s) => /worker/i.test(s.url)), 'worker asset by URL').toEqual([]);
  // 4. Only document, script and stylesheet loads; no fetch/xhr/websocket/beacon/etc.
  expect(network.map((s) => s.type).filter((t) => !['document', 'script', 'stylesheet'].includes(t)), 'resource types').toEqual([]);
  // 5. The analysis worker is an in-memory Blob worker created by our own bundle.
  expect(workers.length).toBeGreaterThanOrEqual(1);
  expect(workers.filter((u) => !u.startsWith('blob:')), 'non-blob workers').toEqual([]);
  // 6. Every request succeeded from the build output, and the CSP was never violated.
  expect(network.filter((s) => s.status !== 200), 'non-200 responses').toEqual([]);
  expect(await cspViolations(page), 'CSP violations').toEqual([]);
});

test('initial load, then a replica analysis: zero further network requests (post-ready silence preserved)', async ({ page }) => {
  const rec = await gotoReady(page);
  await page.getByTestId('replica-rr').click();
  await expect(page.getByTestId('finding-card')).toContainText('L30:L49');
  rec.stop();
  expect(rec.requests.filter((u) => !u.startsWith('blob:') && !u.startsWith('data:'))).toEqual([]);
});

test('recorder control: a worker-issued fetch IS observed by this method (so silence above is meaningful)', async ({ page }) => {
  const { seen } = listen(page);
  // about:blank has no CSP; this only validates that worker requests are visible to the recorder.
  await page.goto('about:blank');
  await page.evaluate((url) => {
    const src = `fetch(${JSON.stringify(url)}).catch(()=>{}).finally(()=>postMessage('done'))`;
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    return new Promise((res) => { w.onmessage = () => res(null); });
  }, `${ORIGIN}/__recorder_control__`);
  expect(seen.some((s) => s.url === `${ORIGIN}/__recorder_control__`)).toBe(true);
});
