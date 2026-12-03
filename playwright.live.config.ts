import { defineConfig } from '@playwright/test';

// Post-deploy smoke test against the public site. No local web server is started.
export default defineConfig({
  testDir: 'tests/live',
  timeout: 240_000,
  expect: { timeout: 60_000 },
  workers: 1,
  reporter: [['list'], ['json', { outputFile: 'live-report/results.json' }]],
});
