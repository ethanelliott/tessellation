import type { ErrorReport } from './error-report.js';
import { sentryEvent } from './sentry-event.js';

const TIMEOUT = 10_000;
const DEFAULT_PAUSE = 60;

export class Sentry {
  private readonly url: string;
  private readonly key: string;
  private pausedUntil = 0;

  constructor(dsn: string) {
    const { protocol, host, username, pathname } = new URL(dsn);
    const path = /^(.*)\/(\d+)$/.exec(pathname);
    if (path === null || username === '') {
      throw new Error(
        'errorReporting.dsn is not a DSN such as https://key@o1.ingest.sentry.io/2.',
      );
    }
    const [, folder, project] = path;
    this.key = username;
    this.url = `${protocol}//${host}${folder}/api/${project}/envelope/`;
  }

  async send(report: ErrorReport): Promise<void> {
    if (Date.now() < this.pausedUntil) {
      return;
    }
    const response = await fetch(this.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-sentry-envelope',
        'x-sentry-auth': `Sentry sentry_version=7, sentry_client=tessellation/1, sentry_key=${this.key}`,
      },
      body: [
        JSON.stringify({ event_id: report.id }),
        JSON.stringify({ type: 'event' }),
        JSON.stringify(sentryEvent(report), jsonSafe),
      ].join('\n'),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    await response.body?.cancel();
    if (response.status === 429) {
      const asked = response.headers.get('retry-after') ?? '';
      const seconds = /^\d+$/.test(asked) ? Number(asked) : DEFAULT_PAUSE;
      this.pausedUntil = Date.now() + seconds * 1000;
    }
    if (!response.ok) {
      throw new Error(`The error tracker answered ${response.status}.`);
    }
  }
}

function jsonSafe(_key: string, value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}
