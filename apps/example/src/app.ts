import {
  inject,
  Logger,
  provideConfig,
  provideHealthServer,
  provideJob,
  provideMetrics,
  type Provider,
  provideTracing,
} from '@tessellation/core';
import {
  type Middleware,
  provideAuth,
  provideHttp,
  provideHttpMiddleware,
  provideRoutes,
} from '@tessellation/http';
import { provideDashboard } from '@tessellation/http/dashboard';
import { provideDatabase, provideJobLock } from '@tessellation/postgres';

import { apiKeys } from './auth.ts';
import { AuthConfig, ProjectsConfig } from './config.ts';
import { meRoutes, projectRoutes } from './projects/project-routes.ts';
import { ProjectStore } from './projects/project-store.ts';
import { projects, tasks } from './projects/schema.ts';

const serverTiming: Middleware = async (_context, next) => {
  const started = performance.now();
  const response = await next();
  return response.header(
    'server-timing',
    `app;dur=${(performance.now() - started).toFixed(2)}`,
  );
};

export function appProviders(): Provider[] {
  return [
    provideHealthServer(),
    provideMetrics(),
    provideTracing(),

    provideConfig(AuthConfig),
    provideConfig(ProjectsConfig),

    provideDatabase({ tables: [projects, tasks] }),
    provideJobLock(),

    provideJob({
      name: 'project-report',
      schedule: { cron: '*/5 * * * *' },
      exclusive: true,
      run: async () => {
        const store = inject(ProjectStore);
        const log = inject(Logger).child('report');
        log.info('Project report', await store.totals());
      },
    }),

    provideAuth(apiKeys),
    provideHttpMiddleware(serverTiming),

    provideRoutes(projectRoutes, meRoutes),
    provideDashboard(),
    provideHttp({ prefix: '/api' }),
  ];
}
