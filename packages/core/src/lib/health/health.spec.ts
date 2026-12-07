import { afterEach, describe, expect, it } from 'vitest';

import {
  type Application,
  type ConfigError,
  createApplication,
  HealthServer,
  HealthService,
  inject,
  InjectionToken,
  livenessCheck,
  onStart,
  provide,
  provideConfigValues,
  provideHealthServer,
  type Provider,
  readinessCheck,
} from '../../index.js';

const apps: Application[] = [];

function app(...providers: Provider[]): Application {
  const created = createApplication({ providers });
  apps.push(created);
  return created;
}

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((a) => a.stop()));
});

describe('HealthService', () => {
  it('is ready only while running', async () => {
    const gate: PromiseWithResolvers<void> = Promise.withResolvers();
    const shutdownGate: PromiseWithResolvers<void> = Promise.withResolvers();
    const application = app(
      onStart(async () => {
        await gate.promise;
      }),
      onStart(() => () => shutdownGate.promise),
    );
    const health = application.injector.get(HealthService);

    const started = application.start();
    expect(await health.readiness()).toEqual({
      status: 'down',
      state: 'starting',
      checks: {},
    });

    gate.resolve();
    await started;
    expect((await health.readiness()).status).toBe('up');

    const stopped = application.stop();
    expect(await health.readiness()).toMatchObject({
      status: 'down',
      state: 'stopping',
    });
    shutdownGate.resolve();
    await stopped;
  });

  it('is alive while starting and stopping, but not once stopped', async () => {
    const gate: PromiseWithResolvers<void> = Promise.withResolvers();
    const shutdownGate: PromiseWithResolvers<void> = Promise.withResolvers();
    const application = app(
      onStart(async () => {
        await gate.promise;
      }),
      onStart(() => () => shutdownGate.promise),
    );
    const health = application.injector.get(HealthService);

    const started = application.start();
    expect((await health.liveness()).status).toBe('up');
    gate.resolve();
    await started;

    const stopped = application.stop();
    expect((await health.liveness()).status).toBe('up');
    shutdownGate.resolve();
    await stopped;

    expect(await health.liveness()).toEqual({
      status: 'down',
      state: 'stopped',
      checks: {},
    });
  });

  it('is not alive after a failed start', async () => {
    const application = app(
      onStart(() => {
        throw new Error('boom');
      }),
    );
    const health = application.injector.get(HealthService);

    await expect(application.start()).rejects.toThrow('boom');

    expect(await health.liveness()).toMatchObject({
      status: 'down',
      state: 'failed',
    });
  });

  it('runs checks in the injection context and reports each one', async () => {
    const TARGET = new InjectionToken<string>('TARGET');
    const application = app(
      provide(TARGET, { useValue: 'db' }),
      readinessCheck('database', () => inject(TARGET) === 'db'),
      readinessCheck('cache', async () => {
        await Promise.resolve();
      }),
      livenessCheck('event loop', () => true),
    );
    await application.start();
    const health = application.injector.get(HealthService);

    const readiness = await health.readiness();
    expect(readiness.status).toBe('up');
    expect(Object.keys(readiness.checks)).toEqual(['database', 'cache']);
    expect(readiness.checks['database']).toMatchObject({ status: 'up' });
    expect(readiness.checks['database'].durationMs).toBeGreaterThanOrEqual(0);

    const liveness = await health.liveness();
    expect(Object.keys(liveness.checks)).toEqual(['event loop']);
  });

  it('fails on false, errors, rejections and timeouts', async () => {
    const application = app(
      readinessCheck('ok', () => undefined),
      readinessCheck('false', () => false),
      readinessCheck('throws', () => {
        throw new Error('no connection');
      }),
      readinessCheck('rejects', () => Promise.reject(new Error('refused'))),
      readinessCheck('slow', () => new Promise(() => undefined), {
        timeout: 10,
      }),
    );
    await application.start();

    const report = await application.injector.get(HealthService).readiness();

    expect(report.status).toBe('down');
    expect(report.checks['ok'].status).toBe('up');
    expect(report.checks['false'].error).toBe('Check returned false.');
    expect(report.checks['throws'].error).toBe('no connection');
    expect(report.checks['rejects'].error).toBe('refused');
    expect(report.checks['slow'].error).toBe('Timed out after 10ms.');
  });

  it('shares one run between concurrent probes', async () => {
    let runs = 0;
    const gate: PromiseWithResolvers<void> = Promise.withResolvers();
    const application = app(
      readinessCheck('database', async () => {
        runs += 1;
        await gate.promise;
      }),
    );
    await application.start();
    const health = application.injector.get(HealthService);

    const probes = [health.readiness(), health.readiness(), health.readiness()];
    gate.resolve();
    const reports = await Promise.all(probes);

    expect(runs).toBe(1);
    expect(reports.map((report) => report.status)).toEqual(['up', 'up', 'up']);
    await health.readiness();
    expect(runs).toBe(2);
  });

  it('reuses results, passed or failed, for the cache time', async () => {
    let runs = 0;
    let healthy = false;
    const application = app(
      readinessCheck(
        'database',
        () => {
          runs += 1;
          return healthy;
        },
        { cache: 50 },
      ),
    );
    await application.start();
    const health = application.injector.get(HealthService);

    expect((await health.readiness()).checks['database']).toMatchObject({
      status: 'down',
    });
    healthy = true;
    expect((await health.readiness()).checks['database']).toMatchObject({
      status: 'down',
      cached: true,
    });
    expect(runs).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect((await health.readiness()).checks['database']).toEqual({
      status: 'up',
      durationMs: expect.any(Number),
    });
    expect(runs).toBe(2);
    expect(() => readinessCheck('bad', () => true, { cache: -1 })).toThrow(
      'Invalid health check "bad" cache -1',
    );
  });

  it('rejects duplicate check names', () => {
    const application = app(
      readinessCheck('db', () => true),
      readinessCheck('db', () => true),
    );

    expect(() => application.injector.get(HealthService)).toThrow(
      'Duplicate readiness check name "db".',
    );
  });
});

describe('provideHealthServer', () => {
  async function probe(
    application: Application,
    path: string,
    method = 'GET',
  ): Promise<{ status: number; body: string }> {
    const { port } = application.injector.get(HealthServer).address ?? {};
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method });
    return { status: response.status, body: await response.text() };
  }

  it('serves liveness and readiness probes', async () => {
    let healthy = true;
    const application = app(
      provideHealthServer({ port: 0, host: '127.0.0.1' }),
      readinessCheck('dependency', () => healthy),
    );
    await application.start();

    const live = await probe(application, '/livez');
    expect(live.status).toBe(200);
    expect(JSON.parse(live.body)).toMatchObject({
      status: 'up',
      state: 'running',
    });

    expect((await probe(application, '/readyz')).status).toBe(200);
    healthy = false;
    const ready = await probe(application, '/readyz?verbose');
    expect(ready.status).toBe(503);
    expect(JSON.parse(ready.body)).toMatchObject({
      status: 'down',
      checks: { dependency: { status: 'down' } },
    });

    expect(await probe(application, '/readyz', 'HEAD')).toEqual({
      status: 503,
      body: '',
    });
    expect((await probe(application, '/other')).status).toBe(404);
    expect((await probe(application, '/livez', 'POST')).status).toBe(404);
  });

  it('supports custom paths', async () => {
    const application = app(
      provideHealthServer({
        port: 0,
        host: '127.0.0.1',
        livenessPath: '/health/live',
        readinessPath: '/health/ready',
      }),
    );
    await application.start();

    expect((await probe(application, '/health/live')).status).toBe(200);
    expect((await probe(application, '/health/ready')).status).toBe(200);
    expect((await probe(application, '/livez')).status).toBe(404);
  });

  it('reports not ready during stop hooks, then closes', async () => {
    const draining: PromiseWithResolvers<void> = Promise.withResolvers();
    const finishDrain: PromiseWithResolvers<void> = Promise.withResolvers();
    const application = app(
      provideHealthServer({ port: 0, host: '127.0.0.1' }),
      onStart(() => async () => {
        draining.resolve();
        await finishDrain.promise;
      }),
    );
    await application.start();
    const { port } = application.injector.get(HealthServer).address ?? {};

    const stopped = application.stop();
    await draining.promise;
    expect((await probe(application, '/readyz')).status).toBe(503);
    expect((await probe(application, '/livez')).status).toBe(200);

    finishDrain.resolve();
    await stopped;
    await expect(fetch(`http://127.0.0.1:${port}/livez`)).rejects.toThrow();
  });

  it('takes settings from the health config section over code options', async () => {
    const application = app(
      provideConfigValues({
        health: { port: '0', livenessPath: '/alive' },
      }),
      provideHealthServer({ port: 1, host: '127.0.0.1' }),
    );
    await application.start();

    expect(application.injector.get(HealthServer).address?.port).not.toBe(1);
    expect((await probe(application, '/alive')).status).toBe(200);
    expect((await probe(application, '/livez')).status).toBe(404);
    expect((await probe(application, '/readyz')).status).toBe(200);
  });

  it('rejects invalid health settings', async () => {
    const application = app(
      provideConfigValues({
        health: { port: 70_000, readinessPath: 'ready', extra: 1 },
      }),
      provideHealthServer(),
    );

    const error = (await application
      .start()
      .catch((caughtError: unknown) => caughtError)) as ConfigError;

    expect(error.issues.map((i) => `${i.path}: ${i.message}`)).toEqual([
      'health.port: Expected an integer from 0 to 65535.',
      'health.readinessPath: Expected a path starting with "/".',
      'health.extra: Unknown key.',
    ]);
  });

  it('treats the health section as unknown without the health server', async () => {
    const application = app(provideConfigValues({ health: { port: 1 } }));

    const error = (await application
      .start()
      .catch((caughtError: unknown) => caughtError)) as ConfigError;

    expect(error.issues[0]?.message).toBe('Unknown config section.');
  });
});
