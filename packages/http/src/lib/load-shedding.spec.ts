import {
  type Application,
  createApplication,
  HealthService,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfigValues,
  provideMetrics,
} from '@tessellation/core';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';

import { HttpServer, provideHttp, provideRoutes, routes } from '../index.js';
import { describeOverload, overloadOf } from './load-shedding.js';

const tree = routes('/', (r) => [
  r.get('/hello', { handler: () => ({ hello: 'world' }) }),
]);

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(
  loadShedding: Record<string, unknown> | undefined,
): Promise<{ app: Application; url: string; logs: LogRecord[] }> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { port: 0, host: '127.0.0.1', transport: 'node', loadShedding },
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideMetrics({ processMetrics: false }),
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  apps.push(app);
  await app.start();
  return {
    app,
    url: `http://127.0.0.1:${String(app.injector.get(HttpServer).port)}`,
    logs,
  };
}

function saturate(block: number, isOver: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const spin = (): void => {
      const end = Date.now() + block;
      while (Date.now() < end) {
        // Holds the event loop, as a CPU-bound handler would.
      }
      if (isOver()) {
        resolve();
      } else {
        setImmediate(spin);
      }
    };
    spin();
  });
}

async function statusWhen(url: string, wanted: number): Promise<Response> {
  const deadline = Date.now() + 6000;
  for (;;) {
    const response = await fetch(url);
    if (response.status === wanted || Date.now() > deadline) {
      return response;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('load shedding', () => {
  it('answers 503 while the event loop is saturated, and recovers after', async () => {
    const { app, url, logs } = await start({
      enabled: true,
      maxEventLoopDelay: '200ms',
      sampleInterval: '100ms',
      retryAfter: '2500ms',
    });
    expect((await statusWhen(`${url}/hello`, 200)).status).toBe(200);

    let over = false;
    onTestFinished(() => {
      over = true;
    });
    const busy = saturate(300, () => over);
    const shed = await statusWhen(`${url}/hello`, 503);
    expect(shed.status).toBe(503);
    expect(shed.headers.get('retry-after')).toBe('3');
    expect(await shed.json()).toMatchObject({
      status: 503,
      code: 'overloaded',
      detail: 'The server is overloaded; try again in 3 seconds.',
    });
    const report = await app.injector.get(HealthService).readiness();
    expect(report.status).toBe('down');
    expect(report.checks['http-load'].error).toMatch(
      /^Overloaded: event loop delay \d+ms over 200ms\.$/,
    );

    over = true;
    await busy;
    expect((await statusWhen(`${url}/hello`, 200)).status).toBe(200);
    await expect
      .poll(() => app.injector.get(HealthService).readiness())
      .toMatchObject({ checks: { 'http-load': { status: 'up' } } });
    const metrics = await app.injector.get(MetricsRegistry).render();
    expect(metrics).toMatch(
      /http_requests_shed_total\{reason="event_loop_delay"\} [1-9]/,
    );
    const shedding = logs.find((record) => record.message === 'Shedding load');
    expect(shedding?.level).toBe('warn');
    expect(shedding?.fields['overload']).toMatch(/^event loop delay \d+ms/);
    const shedPerEpisode = logs
      .filter((record) => record.message === 'Load is back under its limits')
      .map((record) => Number(record.fields['shed']));
    expect(Math.max(0, ...shedPerEpisode)).toBeGreaterThan(0);
  });

  it('sees an event loop that is blocked for longer than a sample', async () => {
    const { app } = await start({
      enabled: true,
      maxEventLoopDelay: '100ms',
      sampleInterval: '50ms',
    });

    const until = Date.now() + 600;
    await saturate(200, () => Date.now() >= until);

    const report = await app.injector.get(HealthService).readiness();
    expect(report.checks['http-load'].error).toMatch(
      /^Overloaded: event loop delay (19|[2-9]\d)\dms over 100ms\.$/,
    );
  });

  it('sheds past a memory limit', async () => {
    const { url } = await start({
      enabled: true,
      maxRss: '1kb',
      sampleInterval: '20ms',
    });
    const shed = await statusWhen(`${url}/hello`, 503);
    expect(shed.status).toBe(503);
    expect(shed.headers.get('retry-after')).toBe('10');
  });

  it('keeps readiness out of it when told to', async () => {
    const { app, url } = await start({
      enabled: true,
      maxRss: '1kb',
      sampleInterval: '20ms',
      readiness: false,
    });
    expect((await statusWhen(`${url}/hello`, 503)).status).toBe(503);
    const report = await app.injector.get(HealthService).readiness();
    expect(report.checks['http-load'].status).toBe('up');
  });

  it('is off unless enabled', async () => {
    const { app, url } = await start(undefined);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await fetch(`${url}/hello`)).status).toBe(200);
    expect(await app.injector.get(MetricsRegistry).render()).not.toContain(
      'http_requests_shed_total',
    );
  });

  it('reports the first limit passed, and skips limits of 0', () => {
    const limits = { eventLoopDelay: 0, heapUsed: 100, rss: 50 };
    expect(
      overloadOf({ eventLoopDelay: 900, heapUsed: 50, rss: 10 }, limits),
    ).toBeUndefined();
    const overload = overloadOf(
      { eventLoopDelay: 0, heapUsed: 200 * 1024 ** 2, rss: 80 },
      { eventLoopDelay: 500, heapUsed: 150 * 1024 ** 2, rss: 50 },
    );
    expect(overload).toEqual({
      reason: 'heap_used',
      value: 200 * 1024 ** 2,
      limit: 150 * 1024 ** 2,
    });
    expect(overload && describeOverload(overload)).toBe(
      'heap used 200MiB over 150MiB',
    );
  });
});
