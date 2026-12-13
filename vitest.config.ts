import { defineConfig } from 'vitest/config';

// Unit + integration tests run offline against the installed data packs.
// Visual tests need the GPU renderer and run separately: npm run test:visual
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    testTimeout: 120_000,
    hookTimeout: 120_000,
    env: { MAP_ANIMATION_OFFLINE: '1' },
  },
});
