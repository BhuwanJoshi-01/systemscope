import { defineConfig } from 'vitest/config';

// Forks with at most two workers: keeps memory use low on small machines.
export default defineConfig({
  test: {
    pool: 'forks',
    maxWorkers: 2,
    include: ['packages/*/test/**/*.test.ts', 'apps/*/src/**/*.test.{ts,tsx}'],
  },
});
