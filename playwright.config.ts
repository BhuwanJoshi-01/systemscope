import { defineConfig, devices } from '@playwright/test';

const PORT = 7391;
export const E2E_TOKEN = 'e2e-token';

/**
 * Browser tests against the real runner serving the demo manifest.
 * One worker and Chromium only: keeps memory use low on small machines.
 */
export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    viewport: { width: 1440, height: 900 },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command: `node --conditions=development --no-warnings=ExperimentalWarning packages/systemscope/src/bin.ts serve examples/demo-shop --no-open --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/api/health`,
    env: { SYSTEMSCOPE_TOKEN: E2E_TOKEN },
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
});
