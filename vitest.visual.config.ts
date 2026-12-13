import { defineConfig } from 'vitest/config';

// GPU render tests: one file, one fork, long timeouts.
export default defineConfig({
  test: {
    include: ['tests/visual/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 120_000,
    env: { MAP_ANIMATION_OFFLINE: '1' },
  },
});
