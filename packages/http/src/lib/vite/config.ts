import { defineConfig, settings } from '@tessellation/core';

const shape = {
  /** Serve the sources through Vite's development server, instead of what `vite build` made. */
  dev: settings.boolean().default(false),
  /** The directory of the web app, where its `index.html` and `vite.config.ts` are. */
  root: settings.string(/\S/, 'a directory').default('web'),
  /** Where the app is served. Vite's `base` has to be the same. */
  path: settings.string(/^\//, 'a path that starts with /').default('/'),
  /** Where `vite build` puts the app, within `root`. */
  outDir: settings.string(/\S/, 'a directory').default('dist'),
  /** Where in `outDir` the files with a hash in their name are, which browsers may keep. */
  assetsDir: settings.string(/\S/, 'a directory').default('assets'),
  /** The port for Vite's development server, or the first free one after it. */
  port: settings.integer(1, 65_535).default(5173),
};

/** Settings under the `vite` config section. */
export type ViteSettings = settings.Settings<typeof shape>;

/** The `vite` config section. Overrides the settings passed to `provideVite()`. */
export const ViteConfig = defineConfig('vite', shape, {
  registeredBy: 'provideVite()',
});
