import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/docs',
  resolve: { conditions: ['@tessellation/source'] },
  test: {
    name: 'docs',
    watch: false,
    environment: 'node',
    include: ['{src,samples,.vitepress}/**/*.spec.{ts,mts}'],
    reporters: ['default'],
    silent: 'passed-only' as const,
  },
});
