import {
  type ConfigValues,
  inject,
  InjectionToken,
  onStart,
  provide,
  provideConfig,
  type Provider,
} from '@tessellation/core';
import { dependsOn } from '@tessellation/core/integration';

import type { Html } from '../html.js';
import { routes } from '../routes.js';
import { SEPARATE_ROUTES } from '../separate-routes.js';
import { ViteConfig } from './config.js';
import { ViteBuild } from './vite-build.js';
import { ViteServer } from './vite-server.js';
import type { WebApp } from './web-app.js';

const WEB_APP = new InjectionToken<WebApp>('WEB_APP', {
  hint: 'Add provideVite().',
});

/**
 * Serves a web app made with [Vite](https://vite.dev) beside the API, on the
 * same port: from its sources, with hot reloading, while `vite.dev` is on, and
 * otherwise what `vite build` made. Paths that match no route or file get its
 * `index.html`, so that the app can route in the browser. It is outside the
 * server's `prefix`.
 *
 * ```ts
 * providers: [provideRoutes(api), provideVite(), provideHttp({ prefix: '/api' })];
 * ```
 *
 * ```yaml
 * # config/application-dev.yaml
 * vite:
 *   dev: true
 * ```
 */
export function provideVite(
  values?: ConfigValues<typeof ViteConfig>,
): Provider[] {
  return [
    provideConfig(ViteConfig, values),
    provide(WEB_APP, {
      useFactory: () => {
        const settings = inject(ViteConfig);
        return settings.dev
          ? new ViteServer(settings)
          : new ViteBuild(settings);
      },
    }),
    provide(SEPARATE_ROUTES, {
      multi: true,
      useFactory: () => {
        const app = inject(WEB_APP);
        const { path } = inject(ViteConfig);
        const tree = routes(path, { hidden: true }, (r) => [
          r.get('/*file', {
            handler: (context) => app.serve(context, context.params.file),
          }),
        ]);
        return { name: 'web app', path, tree, globalMiddleware: true };
      },
    }),
    onStart(
      async () => {
        const app = inject(WEB_APP);
        await app.start();
        return () => app.close();
      },
      { commands: false },
    ),
  ];
}

/**
 * The tags that load an entry of the web app, for pages made on the server: its
 * script and styles, and while `vite.dev` is on, hot reloading. The Vite config
 * needs `build.manifest: true` and the entry in `build.rolldownOptions.input`.
 *
 * ```ts
 * html`<head>${await viteTags('src/checkout.ts')}</head>`
 * ```
 */
export function viteTags(entry: string): Promise<Html> {
  return inject(WEB_APP).tags(entry);
}

dependsOn(viteTags, WEB_APP);
