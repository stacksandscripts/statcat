import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Integration tests require a live PostgreSQL with migrations applied. They are
// kept out of the default `npm test` run so the unit suite stays fast and
// dependency-free.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    setupFiles: ['tests/integration/setup.ts'],
    globalSetup: ['tests/integration/global-setup.ts'],
    // Each test owns a transaction it rolls back, but they share one database,
    // so they run in sequence rather than fighting over the same rows.
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 20_000,
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('.', import.meta.url)) },
  },
});
