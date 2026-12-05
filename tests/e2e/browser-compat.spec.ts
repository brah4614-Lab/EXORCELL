import { test, expect } from '@playwright/test';
import { installCspRecorder, cspViolations, recordRequests, networkRequests } from './fixtures.ts';

test('browser compatibility: production worker and local RR replica', async ({ page }) => {
  await installCspRecorder(page);
  const recorder = recordRequests(page);
  await page.goto('/');
  await expect(page.getByTestId('worker-status')).toHaveText('Ready', { timeout: 60_000 });
  const requestsAtReady = recorder.requests.length;
  await page.getByTestId('replica-rr').click();
  await expect(page.getByTestId('finding-card')).toContainText('HIGH', { timeout: 60_000 });
  await expect(page.getByTestId('finding-card')).toContainText('L30:L49');
  recorder.stop();
  expect(
    networkRequests({ requests: recorder.requests.slice(requestsAtReady), stop() {} }),
    'network requests after the worker is ready',
  ).toEqual([]);
  expect(await cspViolations(page)).toEqual([]);
});
