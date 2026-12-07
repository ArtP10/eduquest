import { defineConfig } from '@playwright/test';

// Assumes the stack is already running (see README.md):
//   Postgres on :5433, server on :3000, Angular client on :4200.
export default defineConfig({
  testDir: './tests',
  timeout: 180_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  outputDir: './artifacts/test-results',
  use: {
    baseURL: process.env['E2E_CLIENT_URL'] ?? 'http://localhost:4200',
    viewport: { width: 1280, height: 800 },
    trace: 'retain-on-failure',
    // Set E2E_CHANNEL=chrome|msedge to use an installed browser instead of the bundled chromium.
    channel: process.env['E2E_CHANNEL'] || undefined
  }
});
