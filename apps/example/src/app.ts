import {
  inject,
  Logger,
  provideConfig,
  provideJob,
  provideMetrics,
  provideTracing,
  type Provider,
  provideHealthServer,
} from '@tessellation/core';
import { type Middleware, provideAuth, provideHttp } from '@tessellation/http';
import { provideDatabase, provideJobLock } from '@tessellation/postgres';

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
    // Spans for requests and jobs; exported over OTLP when tracing.otlp.url is set.
    provideTracing(),

    provideConfig(AuthConfig, ProjectsConfig),

    // PostgreSQL: connects and applies migrations/ on start, adds a
    // `postgres` readiness check, closes the pool after requests drain.
    // Before provideHttp(), so migrations finish before traffic arrives.
    provideDatabase(),
    // Leases in a table, so exclusive jobs run on one replica at a time.
    provideJobLock(),

    // A scheduled job: logs, a span and metrics come with it. Exclusive:
    // however many replicas run, each report is made once.
    provideJob({
      name: 'project-report',
      schedule: '*/5 * * * *',
      exclusive: true,
      run: async () => {
        // inject() works until the first await, so inject first.
        const store = inject(ProjectStore);
        const log = inject(Logger).child('report');
        log.info('Project report', await store.totals());
      },
    }),

    // Authenticates every request; routes opt in with authenticated().
    provideAuth(apiKeys),

    provideHttp({
      prefix: '/api',
      routes: [projectRoutes, meRoutes],
      middleware: [serverTiming],
    }),
  ];
}
