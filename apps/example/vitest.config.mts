import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/example',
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
