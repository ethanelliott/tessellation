import {
  inject,
  onStart,
  provideConfig,
  type Provider,
  provideHealthServer,
  readinessCheck,
} from '@tessellation/core';
import { type Middleware, provideHttp } from '@tessellation/http';

import { AuthConfig, ProjectsConfig } from './config.ts';
import { meRoutes, projectRoutes } from './projects/project-routes.ts';
import { ProjectStore } from './projects/project-store.ts';

/** Adds a Server-Timing header to every response. */
const serverTiming: Middleware = async (_context, next) => {
  const started = performance.now();
  const response = await next();
  return response.header(
    'server-timing',
    `app;dur=${(performance.now() - started).toFixed(2)}`,
  );
};

/** Everything the app is made of. Used by main.ts and by the tests. */
export function appProviders(): Provider[] {
  return [
    // First, so probes answer while the rest starts up.
    provideHealthServer(),

    provideConfig(AuthConfig, ProjectsConfig),
    onStart(() => inject(ProjectStore).connect()),
    readinessCheck('store', () => inject(ProjectStore).ping()),

    provideHttp({
      prefix: '/api',
      routes: [projectRoutes, meRoutes],
      middleware: [serverTiming],
    }),
  ];
}
