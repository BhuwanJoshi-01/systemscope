import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

const PORT = 7391;
/** A second runner serving a generated 500-node system, for the performance test. */
export const LARGE_PORT = 7392;
export const E2E_TOKEN = 'e2e-token';
/** Trust and settings for the test runners: never the real ~/.config. */
const CONFIG_DIR = fileURLToPath(new URL('./e2e/.generated/config/', import.meta.url));
const RUN_CLI =
  'node --conditions=development --no-warnings=ExperimentalWarning packages/systemscope/src/bin.ts';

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
  webServer: [
    {
      // The demo command serves a fresh copy of examples/demo-shop: every browser test uses it.
      // With --live, shoppers use it all along, as live mode would show a real system.
      command: `${RUN_CLI} demo --no-open --port ${PORT} --live`,
      url: `http://127.0.0.1:${PORT}/api/health`,
      env: { SYSTEMSCOPE_TOKEN: E2E_TOKEN, SYSTEMSCOPE_CONFIG_DIR: CONFIG_DIR },
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      // Stop like Ctrl+C does, so the runner closes cleanly (the demo removes its copy).
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
    },
    {
      command: `node --no-warnings=ExperimentalWarning e2e/fixtures/write-large.ts && ${RUN_CLI} serve e2e/.generated/large --no-open --port ${LARGE_PORT}`,
      url: `http://127.0.0.1:${LARGE_PORT}/api/health`,
      env: { SYSTEMSCOPE_TOKEN: E2E_TOKEN, SYSTEMSCOPE_CONFIG_DIR: CONFIG_DIR },
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      // Stop like Ctrl+C does, so the runner closes cleanly (the demo removes its copy).
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
    },
  ],
});
