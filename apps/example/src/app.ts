import {
  inject,
  onStart,
  Logger,
  provideConfig,
  provideJob,
  provideMetrics,
  provideTracing,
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
    // Spans for requests and jobs; exported over OTLP when tracing.otlp.url is set.
    provideTracing(),

    provideConfig(AuthConfig, ProjectsConfig),
    onStart(() => inject(ProjectStore).connect()),
    readinessCheck('store', () => inject(ProjectStore).ping()),

    // A scheduled job: logs, a span and metrics come with it.
    provideJob({
      name: 'project-report',
      schedule: '*/5 * * * *',
      run: () => {
        const projects = inject(ProjectStore).list();
        inject(Logger)
          .child('report')
          .info('Project report', {
            projects: projects.length,
            tasks: projects.reduce(
              (sum, project) => sum + project.taskCount,
              0,
            ),
          });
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
