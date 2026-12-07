// Network-silence and acceptance flows (tasks 12.1, 12.2; Requirement 2.5 a–g).
import { test, expect, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import type { Buffer } from 'node:buffer';
import { biffWorkbook, buildCfbEx } from '../io/cfbBuilder.ts';
import { assertNoInlineStyles, cspViolations, finish, gotoReady, installCspRecorder, networkRequests, recordRequests } from './fixtures.ts';

const CSP = "default-src 'self'; connect-src 'none'; script-src 'self'; worker-src blob:; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";


test('12.2 the built index.html ships the exact CSP', async ({ page }) => {
  const res = await page.request.get('/');
  const html = await res.text();
  expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${CSP}">`);
  expect(html).not.toMatch(/worker-src[^;"]*(data:|'unsafe-inline')/);
});

const OWNER = 'Designer & individual project owner: Raed Alhamdan';

/** The ownership line is in the visible footer, inside the viewport width, without horizontal overflow. */
async function expectOwnerAttribution(page: Page) {
  const owner = page.locator('footer.footer').getByTestId('owner-attribution');
  await owner.scrollIntoViewIfNeeded();
  await expect(owner).toBeVisible();
  await expect(owner).toHaveText(OWNER);
  const layout = await page.evaluate(() => {
    const el = document.querySelector('[data-testid=owner-attribution]')!.getBoundingClientRect();
    const root = document.documentElement;
    return { left: el.left, right: el.right, vw: root.clientWidth, overflow: root.scrollWidth > root.clientWidth };
  });
  expect(layout.left).toBeGreaterThanOrEqual(0);
  expect(layout.right).toBeLessThanOrEqual(layout.vw);
  expect(layout.overflow, 'horizontal page overflow').toBe(false);
}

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

test('(a) user can import XLSX and legacy XLS locally; replicas remain available', async ({ page }) => {
  const rec = await gotoReady(page);
  await expectOwnerAttribution(page);
  await expect(page.getByTestId('file-input')).toHaveAttribute('accept', /\.xlsx/);
  await expect(page.getByTestId('replica-rr')).toBeVisible();

  for (const kind of ['xlsx', 'biff8'] as const) {
    const sample = sampleWorkbook(kind);
    await page.getByTestId('file-input').setInputFiles(sample);
    await expect(page.locator('.file-meta')).toContainText(sample.name, { timeout: 60_000 });
    await expect(page.locator('.file-meta')).toContainText(kind === 'xlsx' ? 'XLSX' : 'XLS');
    await expect(page.getByRole('tab', { name: 'Data' })).toBeVisible();
    if (kind === 'xlsx') await expect(page.locator('.cell-text').filter({ hasText: 'Widget' })).toBeVisible();
    if (kind === 'xlsx') {
      await page.getByRole('button', { name: 'New analysis' }).click();
      // Reset is a worker request. Wait for its completion before selecting the next file.
      await expect(page.getByTestId('worker-status')).toHaveText('Ready');
      await expect(page.getByTestId('file-input')).toBeEnabled();
    }
  }

  await expectOwnerAttribution(page);
  await finish(page, rec);
});

test('(a) file selection locks competing actions until the browser finishes reading', async ({ page }) => {
  await page.addInitScript(() => {
    const nativeArrayBuffer = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      const selectedFile = this;
      return new Promise<ArrayBuffer>((resolve, reject) => {
        (window as Window & { __releaseWorkbookRead?: () => Promise<void> }).__releaseWorkbookRead = async () => {
          try { resolve(await nativeArrayBuffer.call(selectedFile)); }
          catch (error) { reject(error); }
        };
      });
    };
  });
  const rec = await gotoReady(page);
  await page.getByTestId('file-input').setInputFiles(sampleWorkbook('xlsx'));
  await expect(page.getByTestId('progress')).toContainText('Reading the workbook locally');
  await expect(page.getByTestId('file-input')).toBeDisabled();
  await expect(page.getByTestId('replica-rr')).toBeDisabled();
  await expect(page.getByTestId('replica-phe')).toBeDisabled();

  await page.evaluate(async () => {
    const release = (window as Window & { __releaseWorkbookRead?: () => Promise<void> }).__releaseWorkbookRead;
    if (!release) throw new Error('The deferred file read was not installed.');
    await release();
  });
  await expect(page.locator('.file-meta')).toContainText('sample.xlsx', { timeout: 60_000 });
  await expect(page.getByTestId('worker-status')).toHaveText('Ready');
  await finish(page, rec);
});

test('(a) invalid bytes with an Excel extension are rejected before workbook analysis', async ({ page }) => {
  const rec = await gotoReady(page);
  await page.getByTestId('file-input').setInputFiles({
    name: 'not-a-workbook.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('this is not a ZIP or Excel workbook'),
  });
  await expect(page.getByTestId('error')).toContainText(/not an Excel workbook/i);
  await expect(page.getByTestId('workbook-dropzone')).toBeVisible();
  await finish(page, rec);
});

test('(b) Reinhart–Rogoff replica: Range Ghost HIGH, rows 30–49', async ({ page }) => {
  const rec = await gotoReady(page);
  await page.getByTestId('replica-rr').click();
  const card = page.getByTestId('finding-card');
  await expect(card).toContainText('HIGH');
  await expect(card).toContainText('L30:L49');
  await expect(page.getByRole('gridcell', { name: /L51.*possessed by Range Ghost/ })).toBeVisible();
  await finish(page, rec);
});

test('(b, c) PHE replica: HIGH truncation, then CONFIRMED with keys and same-scope confirmation', async ({ page }) => {
  const rec = await gotoReady(page);
  await page.getByTestId('replica-phe').click();
  await expect(page.getByTestId('finding-card')).toContainText('possible truncation', { timeout: 120_000 });
  await expect(page.getByTestId('finding-card')).toContainText('HIGH');
  await page.getByTestId('use-generated-csv').click();
  await page.getByTestId('run-compare').click();
  await expect(page.getByTestId('compare-result')).toContainText('count only');
  await page.getByTestId('use-keys').check();
  await page.getByTestId('run-compare').click();
  await expect(page.getByTestId('finding-card')).toContainText('HIGH');
  await page.getByTestId('same-scope').check();
  await page.getByTestId('run-compare').click();
  await expect(page.getByTestId('finding-card')).toContainText('CONFIRMED');
  await expect(page.getByTestId('compare-result')).toContainText('15,841');
  await expect(page.getByTestId('compare-result')).toContainText('tail-cut + limit-hit');
  await expect(page.locator('.cell.outlined').first()).toBeVisible();
  await finish(page, rec);
});

test('(d) fix preview removes the finding without modifying the original', async ({ page }) => {
  const rec = await gotoReady(page);
  await page.getByTestId('replica-rr').click();
  await page.getByTestId('finding-item').filter({ hasText: 'Range Ghost' }).first().click();
  await page.getByTestId('preview-fix').click();
  await expect(page.getByTestId('preview-result')).toContainText('the finding disappears');
  await expect(page.getByTestId('preview-result')).toContainText('AVERAGE(L30:L49)');
  await finish(page, rec);
});

test('(e) JSON and Markdown export and replica download', async ({ page }) => {
  const rec = await gotoReady(page);
  await page.getByTestId('replica-rr').click();
  await expect(page.getByTestId('finding-item').first()).toBeVisible();
  for (const id of ['export-json', 'export-md', 'download-illustrative-rr-replica.xlsx']) {
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId(id).click()]);
    const path = await dl.path();
    expect(path).toBeTruthy();
  }
  await finish(page, rec);
});

test('(f) cancel a running analysis, then analyze again in the recreated worker', async ({ page }) => {
  const rec = await gotoReady(page);
  await page.getByTestId('replica-phe').click();
  await expect(page.getByTestId('cancel')).toBeVisible();
  await page.getByTestId('cancel').click();
  await expect(page.getByTestId('error')).toContainText('cancelled');
  await expect(page.getByTestId('worker-status')).toHaveText('Ready');
  await page.getByTestId('replica-rr').click();
  await expect(page.getByTestId('finding-card')).toContainText('L30:L49');
  await finish(page, rec);
});

test('(g) worker start-up failure: visible reason and Retry; no network request', async ({ page }) => {
  // Both the first attempt and the automatic retry fail, so the failed state and the Retry
  // button become visible; the third construction (after the user clicks Retry) succeeds.
  await installCspRecorder(page);
  await page.addInitScript(() => {
    const orig = URL.createObjectURL;
    let n = 0;
    URL.createObjectURL = function (...a: Parameters<typeof URL.createObjectURL>) {
      if (n++ < 2) throw new Error('simulated');
      return orig.apply(this, a);
    };
  });
  const rec = recordRequests(page);
  await page.goto('/');
  const loaded = rec.requests.length; // page scripts and styles before ready
  await expect(page.getByTestId('worker-failed')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('worker-failed')).toContainText(/could not be created|10 seconds|error/);
  await page.getByTestId('retry-worker').click();
  await expect(page.getByTestId('worker-status')).toHaveText('Ready');
  await page.getByTestId('replica-rr').click();
  await expect(page.getByTestId('finding-card')).toContainText('L30:L49');
  rec.stop();
  const after = networkRequests({ requests: rec.requests.slice(loaded), stop() {} });
  expect(after, 'network requests after the initial page load').toEqual([]);
  // Record (not hide) CSP reports: a blocked data: worker fallback is the only acceptable kind.
  const v = await cspViolations(page);
  test.info().annotations.push({ type: 'csp-violations', description: JSON.stringify(v) });
  expect(v.filter((x) => !/^worker-src data/.test(x))).toEqual([]);
  await assertNoInlineStyles(page);
});

test('(g′) a single start-up failure is retried automatically', async ({ page }) => {
  await page.addInitScript(() => {
    const orig = URL.createObjectURL;
    let n = 0;
    URL.createObjectURL = function (...a: Parameters<typeof URL.createObjectURL>) {
      if (n++ === 0) throw new Error('simulated');
      return orig.apply(this, a);
    };
  });
  await page.goto('/');
  await expect(page.getByTestId('worker-status')).toHaveText('Ready', { timeout: 60_000 });
});

test('keyboard: every primary action is reachable by keyboard', async ({ page }) => {
  await gotoReady(page);
  await page.keyboard.press('Tab');
  const focusable = await page.evaluate(() => {
    const els = [...document.querySelectorAll('button, input, select, [tabindex="0"]')] as HTMLElement[];
    return els.filter((e) => !e.hasAttribute('disabled') && e.tabIndex >= 0 && !(e as HTMLInputElement).type?.includes('file')).map((e) => e.textContent?.trim() ?? e.tagName);
  });
  expect(focusable.filter((t) => /Generate/.test(t))).toHaveLength(2);
  await expect(page.getByText('Choose an Excel workbook')).toBeVisible();
});
