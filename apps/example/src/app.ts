import {
  inject,
  onStart,
  provideConfig,
  provideMetrics,
  type Provider,
  provideHealthServer,
  readinessCheck,
} from '@tessellation/core';
import { type Middleware, provideAuth, provideHttp } from '@tessellation/http';

import { apiKeys } from './auth.ts';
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
    // Prometheus metrics on the health port, including HTTP request durations.
    provideMetrics(),

    provideConfig(AuthConfig, ProjectsConfig),
    onStart(() => inject(ProjectStore).connect()),
    readinessCheck('store', () => inject(ProjectStore).ping()),

    // Authenticates every request; routes opt in with authenticated().
    provideAuth(apiKeys),

    provideHttp({
      prefix: '/api',
      routes: [projectRoutes, meRoutes],
      middleware: [serverTiming],
    }),
  ];
}
