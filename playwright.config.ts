import { defineConfig } from '@playwright/test';

// Full acceptance suite on Chromium; a focused production-worker smoke also runs on Firefox and WebKit.
// This is browser-engine coverage on the Linux CI image, not cross-OS or mobile-device certification.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 180_000,
  expect: { timeout: 60_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    acceptDownloads: true,
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox-smoke', testMatch: /browser-compat\.spec\.ts/, use: { browserName: 'firefox' } },
    { name: 'webkit-smoke', testMatch: /browser-compat\.spec\.ts/, use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: 'npx vite preview --port 4173 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
