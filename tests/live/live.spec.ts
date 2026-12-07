// Post-deploy smoke test against the public GitHub Pages site (not the local preview).
// It checks the published build: exact CSP, a working worker, both replicas, the fix preview,
// the source comparison, no network requests after ready and no CSP violations. At the final
// assertion point, localStorage and sessionStorage are empty, and no document-accessible cookies are
// present; this is not an audit of every storage mechanism or operation (e.g. IndexedDB is not checked).
import { test, expect } from '@playwright/test';
import * as XLSX from 'xlsx';
import type { Buffer } from 'node:buffer';
import { biffWorkbook, buildCfbEx } from '../io/cfbBuilder.ts';

const URL = process.env.LIVE_URL ?? 'https://brah4614-lab.github.io/EXORCELL/';
const CSP = "default-src 'self'; connect-src 'none'; script-src 'self'; worker-src blob:; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";

function sampleWorkbook(bookType: 'xlsx' | 'biff8') {
  if (bookType === 'biff8') {
    const xls = buildCfbEx({ streams: [{ name: 'Workbook', data: biffWorkbook(0x0600, [{ name: 'Data' }]).data }] }).bytes;
    return {
      name: 'sample.xls',
      mimeType: 'application/vnd.ms-excel',
      buffer: Buffer.from(xls),
    };
  }

  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ['Item', 'Quantity', 'Unit price'],
    ['Widget', 2, 3],
    ['Gadget', 4, 5],
  ]);
  XLSX.utils.book_append_sheet(workbook, sheet, 'Data');
  const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
  return {
    name: 'sample.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer,
  };
}

test('live site: published build works locally with zero network after ready', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const resp = await page.goto(URL);
  expect(resp?.status()).toBe(200);
  const html = (await resp?.text()) ?? '';
  expect(html.split(CSP).length - 1, 'exact CSP once in the served HTML').toBe(1);
  await expect(page.getByTestId('worker-status')).toHaveText('Ready', { timeout: 60_000 });
  const atReady = requests.length;
  test.info().annotations.push({ type: 'requests-before-ready', description: requests.map((u) => u.replace(URL, './')).join(' | ') });

  await page.getByTestId('replica-rr').click();
  await expect(page.getByTestId('finding-card')).toContainText('HIGH');
  await expect(page.getByTestId('finding-card')).toContainText('L30:L49');
  await page.getByTestId('preview-fix').click();
  await expect(page.getByTestId('preview-result')).toContainText('the finding disappears');

  await page.getByRole('button', { name: 'New analysis' }).click();
  await page.getByTestId('replica-phe').click();
  await expect(page.getByTestId('finding-card')).toContainText('possible truncation', { timeout: 120_000 });
  await page.getByTestId('use-generated-csv').click();
  await page.getByTestId('use-keys').check();
  await page.getByTestId('same-scope').check();
  await page.getByTestId('run-compare').click();
  await expect(page.getByTestId('finding-card')).toContainText('CONFIRMED');
  await expect(page.getByTestId('compare-result')).toContainText('15,841');

  // Direct user-file import: one current XLSX and one legacy XLS, both generated in-memory by this test.
  await page.getByRole('button', { name: 'New analysis' }).click();
  await expect(page.getByTestId('worker-status')).toHaveText('Ready');
  await expect(page.getByTestId('workbook-dropzone')).toBeVisible();
  for (const kind of ['xlsx', 'biff8'] as const) {
    const sample = sampleWorkbook(kind);
    await page.getByTestId('file-input').setInputFiles(sample);
    await expect(page.locator('.file-meta')).toContainText(sample.name, { timeout: 60_000 });
    await expect(page.locator('.file-meta')).toContainText(kind === 'xlsx' ? 'XLSX' : 'XLS');
    await expect(page.getByRole('tab', { name: 'Data' })).toBeVisible();
    if (kind === 'xlsx') await expect(page.locator('.cell-text').filter({ hasText: 'Widget' })).toBeVisible();
    if (kind === 'xlsx') {
      await page.getByRole('button', { name: 'New analysis' }).click();
      await expect(page.getByTestId('worker-status')).toHaveText('Ready');
      await expect(page.getByTestId('workbook-dropzone')).toBeVisible();
    }
  }

  await page.getByRole('button', { name: 'New analysis' }).click();
  await expect(page.getByTestId('worker-status')).toHaveText('Ready');
  await expect(page.getByTestId('workbook-dropzone')).toBeVisible();
  await page.getByTestId('file-input').setInputFiles({
    name: 'invalid-live-sample.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('not an Excel workbook'),
  });
  await expect(page.getByTestId('error')).toContainText(/not an Excel workbook/i);

  const after = requests.slice(atReady).filter((u) => !u.startsWith('blob:') && !u.startsWith('data:'));
  expect(after, 'network requests after ready').toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp), 'CSP violations').toEqual([]);
  expect(await page.evaluate(() => ({ ls: localStorage.length, ss: sessionStorage.length, cookie: document.cookie }))).toEqual({ ls: 0, ss: 0, cookie: '' });
  await page.screenshot({ path: 'live-report/live-site.png', fullPage: false });
});
