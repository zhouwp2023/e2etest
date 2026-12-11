import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.PORT || 3210);
const baseURL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  // One worker: every case performs its own login, so no state is shared (QR-4).
  workers: 1,
  timeout: 30_000,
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
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  },
});
