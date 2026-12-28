import {
  ConfigService,
  type HealthReport,
  HealthService,
  inject,
  Jobs,
  JobsConfig,
  type JobStatus,
  LoggingConfig,
} from '@tessellation/core';
import { CONFIG_SECTIONS } from '@tessellation/core/integration';

import type { CompiledRoute } from '../compile.js';
import { html, type Html } from '../html.js';
import { RouteUrls } from '../urls.js';
import { clock, dump, milliseconds } from './format.js';
import { hideSecrets } from './hide-secrets.js';
import { layout, link, numberHeading, table } from './layout.js';

export function scheduledJobs(): JobStatus[] {
  return inject(JobsConfig, { optional: true }) === undefined
    ? []
    : inject(Jobs).status();
}

export function jobsPage(): Html {
  return layout(
    { title: 'Jobs', page: '/jobs' },
    table(
      [
        'Job',
        'Schedule',
        'Next run',
        'Last run',
        'Outcome',
        numberHeading('Duration'),
        '',
      ],
      scheduledJobs().map(jobRow),
      'No jobs are scheduled here. Add one with provideJob().',
    ),
  );
}

function jobRow(job: JobStatus): Html {
  const { lastRun, nextRun, lastDurationMs, lastOutcome } = job;
  return html`<tr>
    <td>${job.name}</td>
    <td><code>${job.schedule}</code></td>
    <td>${nextRun && clock(nextRun)}</td>
    <td>${lastRun && clock(lastRun)}</td>
    <td class="${lastOutcome === 'failure' ? 'bad' : ''}">
      ${job.running ? 'running' : lastOutcome}
    </td>
    <td class="number">
      ${lastDurationMs === undefined ? '' : milliseconds(lastDurationMs)}
    </td>
    <td>
      <form
        method="post"
        action="${link(`/jobs/${encodeURIComponent(job.name)}/run`)}"
      >
        <button>Run now</button>
      </form>
    </td>
  </tr>`;
}

export function routesPage(): Html {
  const { routes } = inject(RouteUrls);
  return layout(
    { title: 'Routes', page: '/routes' },
    table(
      ['Method', 'Path', 'Name', 'Summary', 'Signed in', 'Middleware'],
      routes.map(routeRow),
      'No routes. Add some with provideRoutes().',
    ),
  );
}

function routeRow(route: CompiledRoute): Html {
  const { docs } = route;
  return html`<tr>
    <td><code>${kindOf(route)}</code></td>
    <td class="name"><code>${route.path}</code></td>
    <td>${route.name}</td>
    <td>${docs.summary}</td>
    <td>${docs.secured ? 'yes' : ''}</td>
    <td class="number">${route.middleware.length}</td>
  </tr>`;
}

function kindOf({ method, websocket, events }: CompiledRoute): string {
  if (websocket !== undefined) {
    return 'WEBSOCKET';
  }
  return events === undefined ? method : 'EVENTS';
}

function listed(names: readonly string[]): string {
  return names.length === 0 ? 'none' : names.join(', ');
}

export function configPage(): Html {
  const config = inject(ConfigService);
  const redacted = inject(LoggingConfig, { optional: true })?.redact.keys;
  const sections = [...new Set(inject(CONFIG_SECTIONS))]
    .map((section) => ({
      key: section.key,
      value: hideSecrets(section.key, config.section(section), redacted),
    }))
    .toSorted((a, b) => a.key.localeCompare(b.key));
  return layout(
    { title: 'Config', page: '/config' },
    html`<p>
        Profiles: ${listed(config.profiles)}. Files: ${listed(config.files)}. A
        secret is hidden when its setting is a
        <code>settings.secret()</code> or its name says so.
      </p>
      ${sections.map(
        ({ key, value }) =>
          html`<h2>${key}</h2>
            <pre>${dump(value)}</pre>`,
      )}`,
  );
}

export async function healthPage(): Promise<Html> {
  const health = inject(HealthService);
  const [readiness, liveness] = await Promise.all([
    health.readiness(),
    health.liveness(),
  ]);
  return layout(
    { title: 'Health', page: '/health' },
    html`${report('Ready', readiness)}${report('Alive', liveness)}`,
  );
}

function report(title: string, { status, checks }: HealthReport): Html {
  const tone = (value: string): string => (value === 'down' ? 'bad' : '');
  return html`<h2>${title}: <span class="${tone(status)}">${status}</span></h2>
    ${table(
      ['Check', 'Status', 'Error', numberHeading('Duration')],
      Object.entries(checks).map(
        ([name, check]) =>
          html`<tr>
            <td>${name}</td>
            <td class="${tone(check.status)}">${check.status}</td>
            <td class="name">${check.error}</td>
            <td class="number">${milliseconds(check.durationMs)}</td>
          </tr>`,
      ),
      'No checks.',
    )}`;
}
