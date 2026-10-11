import { defineConfig } from 'vitest/config';

// Real Electron integration tests, kept separate from the fast pure unit suite.
export default defineConfig({
  test: {
    include: ['tests/desktop.test.ts'],
    fileParallelism: false,
    hookTimeout: 45_000,
    testTimeout: 45_000,
  },
});
