import {
  type ConfigValues,
  inject,
  Jobs,
  Logger,
  onStart,
  provide,
  provideConfig,
  provideDoctorCheck,
  type Provider,
} from '@tessellation/core';
import { provideRecorder } from '@tessellation/core/integration';

import { badRequest, notFound } from '../errors.js';
import { redirect, reply, type Reply } from '../reply.js';
import type { HttpRequest } from '../request.js';
import { type Middleware, routes, type RouteTree } from '../routes.js';
import { SEPARATE_ROUTES } from '../separate-routes.js';
import { type EventSink, sse, type StreamCleanup } from '../streaming.js';
import { activityPage, tracePage } from './activity-pages.js';
import { DashboardConfig } from './config.js';
import { guard } from './guard.js';
import { DashboardHistory } from './history.js';
import { link } from './layout.js';
import { logPage } from './log-page.js';
import { profilePage } from './profile-page.js';
import { DashboardProfiles } from './profiles.js';
import {
  configPage,
  healthPage,
  jobsPage,
  routesPage,
  scheduledJobs,
} from './system-pages.js';

const REFRESH_INTERVAL = 250;
const LONGEST_PROFILE = 60;

/** Options of `provideDashboard()`: defaults for the `dashboard` config section, and middleware. */
export interface DashboardOptions extends ConfigValues<typeof DashboardConfig> {
  /** Runs around every page, such as `requires('admin')`. The server's own middleware does not run. */
  middleware?: readonly Middleware[];
}

/**
 * A dashboard for development, at `/dashboard`: what each request, job and
 * message did, with its queries, spans and logs, and the application's
 * routes, jobs, health and configuration. Off until `dashboard.enabled` is
 * set, and then answers only the machine it runs on. Needs `provideHttp()`.
 *
 * @example
 * ```ts
 * providers: [provideDashboard(), provideHttp()];
 * ```
 *
 * ```yaml
 * # config/application-dev.yaml
 * dashboard:
 *   enabled: true
 * ```
 */
export function provideDashboard(options: DashboardOptions = {}): Provider[] {
  const { middleware = [], ...settings } = options;
  return [
    provideConfig(DashboardConfig, settings),
    DashboardHistory,
    DashboardProfiles,
    provideRecorder(() =>
      inject(DashboardConfig).enabled ? inject(DashboardHistory) : undefined,
    ),
    provide(SEPARATE_ROUTES, {
      multi: true,
      useFactory: () => {
        const { enabled, path } = inject(DashboardConfig);
        return enabled
          ? { name: 'dashboard', path, tree: pages(path, middleware) }
          : undefined;
      },
    }),
    provideDoctorCheck({
      name: 'the dashboard',
      run: () => {
        const { enabled, localOnly, path } = inject(DashboardConfig);
        const open = !localOnly && middleware.length === 0;
        return enabled
          ? [
              {
                level: open ? 'problem' : 'advice',
                message: `The dashboard is on at ${path}, and shows queries, logs and configuration${open ? ' to anyone' : ''} (dashboard.enabled).`,
                fix: 'Turn it off, or let only people you trust sign in to it with middleware.',
              },
            ]
          : [];
      },
    }),
    onStart(() => {
      const { enabled, localOnly } = inject(DashboardConfig);
      if (enabled && !localOnly && middleware.length === 0) {
        inject(Logger)
          .child('dashboard')
          .warn(
            'The dashboard is open to anyone who can reach this server, and shows queries, logs and configuration. Set dashboard.localOnly, or give provideDashboard() middleware that signs people in.',
          );
      }
    }),
  ];
}

function pages(path: string, middleware: readonly Middleware[]): RouteTree {
  return routes(
    path,
    { hidden: true, middleware: [guard, ...middleware] },
    (r) => [
      r.get('/', {
        handler: ({ query }) =>
          activityPage({
            search: text(query['search']),
            failed: query['failed'] === 'true',
          }),
      }),
      r.get('/traces/:id', { handler: ({ params }) => tracePage(params.id) }),
      r.get('/logs', {
        handler: ({ query }) =>
          logPage({
            search: text(query['search']),
            level: text(query['level']),
          }),
      }),
      r.get('/jobs', { handler: () => jobsPage() }),
      r.post('/jobs/:name/run', {
        handler: ({ params }) => runJob(params.name),
      }),
      r.get('/routes', { handler: () => routesPage() }),
      r.get('/config', { handler: () => configPage() }),
      r.get('/health', { handler: () => healthPage() }),
      r.get('/profile', { handler: () => profilePage() }),
      r.post('/profile', {
        handler: ({ request }) => startProfile(request),
      }),
      r.get('/profile/download', { handler: () => downloadProfile() }),
      r.get('/changes', { handler: () => sse(sendChanges) }),
    ],
  );
}

async function startProfile(
  request: HttpRequest,
): Promise<ReturnType<typeof redirect<303>>> {
  const profiles = inject(DashboardProfiles);
  const form = new URLSearchParams(
    Buffer.from(await request.body()).toString(),
  );
  const seconds = Number(form.get('seconds'));
  if (!(seconds > 0 && seconds <= LONGEST_PROFILE)) {
    throw badRequest(`A profile takes up to ${LONGEST_PROFILE} seconds.`);
  }
  profiles.start(form.get('kind') === 'memory' ? 'memory' : 'cpu', seconds);
  return redirect(link('/profile'), 303);
}

function downloadProfile(): Reply<string> {
  const { latest } = inject(DashboardProfiles);
  if (latest === undefined) {
    throw notFound('No profile has been recorded.');
  }
  return reply(200, latest.json, {
    'content-type': 'application/json',
    'content-disposition': `attachment; filename="${latest.file}"`,
  });
}

function runJob(name: string): ReturnType<typeof redirect<303>> {
  if (!scheduledJobs().some((job) => job.name === name)) {
    throw notFound(`No job named "${name}" is scheduled here.`);
  }
  const log = inject(Logger).child('dashboard');
  inject(Jobs)
    .trigger(name)
    .catch((error: unknown) => {
      log.error('Could not run the job', { job: name, err: error });
    });
  return redirect(link('/jobs'), 303);
}

function sendChanges(events: EventSink): StreamCleanup {
  let timer: NodeJS.Timeout | undefined;
  const stop = inject(DashboardHistory).onChange(() => {
    timer ??= setTimeout(() => {
      timer = undefined;
      events.send({ event: 'change', data: '' });
    }, REFRESH_INTERVAL);
  });
  return () => {
    stop();
    clearTimeout(timer);
  };
}

function text(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : '';
}
