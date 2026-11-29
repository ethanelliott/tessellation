import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/example',
  // Use the workspace packages' TypeScript sources, so tests need no build.
  resolve: { conditions: ['@tessellation/source'] },
  test: {
    name: 'example',
    watch: false,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    reporters: ['default'],
    silent: 'passed-only' as const,
  },
});
