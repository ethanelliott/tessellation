import { defineConfig } from 'vitest/config';

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/packages/postgres',
  test: {
    name: 'postgres',
    watch: false,
    globals: true,
    environment: 'node',
    testTimeout: 15_000,
    hookTimeout: 30_000,
    globalSetup: ['./vitest.global-setup.ts'],
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    silent: 'passed-only' as const,
    coverage: {
      reportsDirectory: './test-output/vitest/coverage',
      provider: 'v8' as const,
    },
  },
}));
