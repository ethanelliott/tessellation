import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type Application,
  createApplication,
  type ErrorReport,
  type ErrorReportingOptions,
  inject,
  LOG_SINK,
  Logger,
  type LogRecord,
  provide,
  provideConfigValues,
  provideErrorReporting,
  Tracer,
  withLogFields,
} from '../../index.js';

interface Tracker {
  readonly dsn: string;
  readonly requests: {
    readonly url: string;
    readonly auth: string;
    readonly lines: Record<string, unknown>[];
  }[];
  status: number;
  close: () => void;
}

async function openTracker(): Promise<Tracker> {
  const requests: Tracker['requests'] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      requests.push({
        url: request.url ?? '',
        auth: String(request.headers['x-sentry-auth']),
        lines: body
          .split('\n')
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      });
      response.writeHead(state.status, { 'retry-after': '30' }).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const state: Tracker = {
    dsn: `http://abc@127.0.0.1:${port}/errors/7`,
    requests,
    status: 200,
    close: () => server.close(),
  };
  return state;
}

let tracker: Tracker;
const apps: Application[] = [];

beforeEach(async () => {
  tracker = await openTracker();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(apps.splice(0).map((app) => app.stop()));
  tracker.close();
});

async function start(
  settings: Record<string, unknown>,
  options?: ErrorReportingOptions,
): Promise<{ app: Application; log: Logger; written: LogRecord[] }> {
  const written: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({ errorReporting: settings }),
      provideErrorReporting(undefined, options),
      provide(LOG_SINK, {
        useValue: { write: (record) => written.push(record) },
      }),
    ],
  });
  apps.push(app);
  await app.start();
  return { app, log: app.get(Logger).child('orders'), written };
}

describe('provideErrorReporting', () => {
  it('sends what is logged as an error to Sentry, with what came before', async () => {
    const { app, log } = await start({
      dsn: tracker.dsn,
      environment: 'staging',
      release: 'abc123',
    });
    log.info('Elsewhere');
    withLogFields({ requestId: 'r1' }, () => {
      log.info('Charging', { amount: 5n, password: 'hunter2' });
      const cause = new TypeError('no such card');
      log.error('Could not pay', {
        method: 'POST',
        route: '/orders/:id',
        orderId: 7n,
        err: new Error('Payment failed', { cause }),
      });
    });
    await app.stop();

    expect(tracker.requests).toHaveLength(1);
    const [{ url, auth, lines }] = tracker.requests;
    expect(url).toBe('/errors/api/7/envelope/');
    expect(auth).toContain('sentry_key=abc');
    const [header, type, event] = lines;
    expect(type).toEqual({ type: 'event' });
    expect(header['event_id']).toBe(event['event_id']);
    expect(event).toMatchObject({
      event_id: expect.stringMatching(/^[\da-f]{32}$/) as unknown,
      level: 'error',
      logger: 'orders',
      environment: 'staging',
      release: 'abc123',
      transaction: 'POST /orders/:id',
      logentry: { formatted: 'Could not pay' },
      extra: { orderId: '7', requestId: 'r1' },
      breadcrumbs: {
        values: [
          {
            category: 'orders',
            level: 'info',
            message: 'Charging',
            data: { amount: '5', password: '[Redacted]' },
          },
        ],
      },
      exception: {
        values: [
          { type: 'TypeError', value: 'no such card' },
          { type: 'Error', value: 'Payment failed' },
        ],
      },
    });
    const { values } = event['exception'] as {
      values: { stacktrace: { frames: Record<string, unknown>[] } }[];
    };
    const frames = values[1].stacktrace.frames;
    expect(frames.at(-1)).toMatchObject({
      filename: expect.stringMatching(/error-reporting\.spec\.ts$/) as unknown,
      lineno: expect.any(Number) as unknown,
      in_app: true,
    });
  });

  it('takes no stack frames from the text of a message', async () => {
    const { app, log } = await start({ dsn: tracker.dsn });
    const name = 'lamp\n    at forged (file://elsewhere/x.js:1:1)';
    log.error('Failed', { err: new Error(`No product called ${name}`) });
    await app.stop();

    const [, , event] = tracker.requests[0]?.lines ?? [];
    expect(event).toMatchObject({
      exception: { values: [{ value: `No product called ${name}` }] },
    });
    const text = JSON.stringify(event);
    expect(text).toContain('error-reporting.spec.ts');
    expect(text).not.toContain('"function":"forged"');
  });

  it('gives reports to your own code, in the injection context', async () => {
    const reports: ErrorReport[] = [];
    const { app, log } = await start(
      { level: 'warn' },
      {
        ignore: ({ record }) => record.message === 'Never mind',
        report: (report) => {
          expect(inject(Tracer)).toBeDefined();
          reports.push(report);
        },
      },
    );
    log.info('Fine');
    log.warn('Never mind');
    log.warn('Odd', { err: 'text' });
    expect(app.get(Tracer).enabled).toBe(false);
    await app.stop();
    expect(reports).toMatchObject([
      { record: { message: 'Odd', level: 'warn' }, before: [] },
    ]);
  });

  it('sends what the ignore function fails on, and lets the caller go on', async () => {
    const reports: ErrorReport[] = [];
    const { log, written } = await start(
      {},
      {
        ignore: () => {
          throw new Error('No such field');
        },
        report: (report) => {
          reports.push(report);
        },
      },
    );
    log.error('Odd');
    expect(reports).toMatchObject([{ record: { message: 'Odd' } }]);
    expect(written.at(-1)).toMatchObject({
      level: 'warn',
      logger: 'error-reporting',
      message: 'Could not tell whether to ignore an error; reporting it',
    });
  });

  it('logs what it could not send, and waits when asked to', async () => {
    tracker.status = 429;
    const { log, written } = await start({ dsn: tracker.dsn });
    log.error('First', new Error('one'));
    await vi.waitFor(() =>
      expect(written.at(-1)).toMatchObject({
        logger: 'error-reporting',
        message: 'Could not report an error',
      }),
    );
    tracker.status = 200;
    log.error('Second');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 31_000);
    log.error('Third');
    await vi.waitFor(() => expect(tracker.requests).toHaveLength(2));
    expect(tracker.requests[1].lines[2]).toMatchObject({
      logentry: { formatted: 'Third' },
    });
  });

  it('sends no more than maxPerMinute', async () => {
    const report = vi.fn();
    const { log, written } = await start({ maxPerMinute: 2 }, { report });
    vi.spyOn(Date, 'now').mockReturnValue(0);
    for (let index = 0; index < 5; index += 1) {
      log.error('Again');
    }
    expect(report).toHaveBeenCalledTimes(2);
    vi.spyOn(Date, 'now').mockReturnValue(60_000);
    log.error('Again');
    expect(report).toHaveBeenCalledTimes(3);
    expect(written.at(-1)).toMatchObject({ fields: { reports: 3 } });
  });

  it('does nothing without a destination, and refuses a bad DSN', async () => {
    const { log } = await start({});
    log.error('Nobody hears');
    await expect(start({ dsn: 'https://sentry.io/x' })).rejects.toThrow(
      'errorReporting.dsn is not a DSN',
    );
  });
});
