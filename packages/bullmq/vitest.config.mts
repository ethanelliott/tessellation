import { defineConfig } from 'vitest/config';

export default defineConfig(() => ({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/packages/bullmq',
  test: {
    name: 'bullmq',
    watch: false,
    globals: true,
    environment: 'node',
    globalSetup: ['./vitest.global-setup.ts'],
    // Tests share one server; each uses its own key prefix.
    testTimeout: 15_000,
    include: ['{src,tests}/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    reporters: ['default'],
    silent: 'passed-only' as const,
    coverage: {
      reportsDirectory: './test-output/vitest/coverage',
      provider: 'v8' as const,
    },
  },
}));
