import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.PORT || 3210);
const baseURL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  // One worker: every case performs its own login, so no state is shared (QR-4).
  workers: 1,
  // Per-test budget covers browser/page/navigation startup too. A cold container
  // (first launch after prepare-browser-deps) has been measured taking ~17s for the
  // first page.goto(), which used to exhaust the 30s budget before a single assertion
  // ran and reported a false "empty state missing". Real timeliness is still enforced
  // by `expect.timeout` (5s, QR-2); this only prevents false reds on slow cold starts.
  timeout: 60_000,
  expect: { timeout: 5_000 }, // QR-2: empty state must appear well within 5s
  reporter: [['list']],
  use: {
    baseURL,
    headless: true,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node src/server.js',
    url: `${baseURL}/healthz`,
    reuseExistingServer: false,
    timeout: 30_000,
    // Pin NODE_ENV so the suite result never depends on the ambient shell/CI value.
    // `?simulate=error` (QR-1) is deliberately disabled when NODE_ENV=production, so
    // inheriting `production` here would fail the QR-1 case with a misleading
    // "error state is broken" message. See test-report.md finding T-1.
    env: { ...process.env, NODE_ENV: 'test', PORT: String(PORT), HOST: '127.0.0.1' },
  },
});
