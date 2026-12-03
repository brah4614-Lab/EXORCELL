// Shared E2E helpers: wait for "ready" (page scripts loaded AND worker posted ready), then
// record every request and CSP violation; assert no inline style attributes or style blocks.
import { expect, type Page } from '@playwright/test';

export interface Recorder {
  requests: string[];
  stop(): void;
}

/** Records every request issued by the page or its workers from now on. */
export function recordRequests(page: Page): Recorder {
  const requests: string[] = [];
  const onReq = (r: { url(): string }) => requests.push(r.url());
  page.on('request', onReq);
  return { requests, stop: () => page.off('request', onReq) };
}

/** Network requests: everything except in-memory blob:/data: URLs (no network involved). */
export function networkRequests(rec: Recorder): string[] {
  return rec.requests.filter((u) => !u.startsWith('blob:') && !u.startsWith('data:'));
}

export async function installCspRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(`${e.effectiveDirective} ${e.blockedURI}`);
    });
  });
}

export async function cspViolations(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __csp: string[] }).__csp ?? []);
}

export async function gotoReady(page: Page): Promise<Recorder> {
  await installCspRecorder(page);
  await page.goto('/');
  await expect(page.getByTestId('worker-status')).toHaveText('Ready', { timeout: 60_000 });
  return recordRequests(page);
}

export async function assertNoInlineStyles(page: Page): Promise<void> {
  const counts = await page.evaluate(() => ({
    attrs: document.querySelectorAll('[style]').length,
    blocks: document.querySelectorAll('style').length,
  }));
  expect(counts).toEqual({ attrs: 0, blocks: 0 });
}

export async function finish(page: Page, rec: Recorder, allowedCsp: (v: string) => boolean = () => false): Promise<void> {
  rec.stop();
  expect(networkRequests(rec), 'network requests after ready').toEqual([]);
  const violations = await cspViolations(page);
  expect(violations.filter((v) => !allowedCsp(v)), 'CSP violations').toEqual([]);
  await assertNoInlineStyles(page);
}
