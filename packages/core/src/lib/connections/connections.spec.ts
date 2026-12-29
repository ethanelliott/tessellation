import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type Application,
  createApplication,
} from '../application/application.js';
import { COMMAND_MODE } from '../commands/command-mode.js';
import { provideConfigValues } from '../config/config-options.js';
import { AsyncContext } from '../context/async-context.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { HealthService } from '../health/health.js';
import { LOG_SINK } from '../logging/logger.js';
import { MetricsRegistry } from '../metrics/registry.js';
import type { ConnectionContext, ConnectionStatus } from './connection.js';
import { Connections } from './connections.js';
import { provideConnection } from './provide-connection.js';

const apps: Application[] = [];
let logged: string[] = [];

beforeEach(() => {
  logged = [];
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(1);
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(apps.splice(0).map((app) => app.stop()));
});

async function started(...providers: Provider[]): Promise<Application> {
  const app = createApplication({
    providers: [
      provideConfigValues({ logging: { level: 'info' } }),
      provide(LOG_SINK, {
        useValue: {
          write: ({ message, fields }) => {
            if (typeof fields['connection'] === 'string') {
              logged.push(`${fields['connection']}: ${message}`);
            }
          },
        },
      }),
      ...providers,
    ],
  });
  apps.push(app);
  await app.start();
  return app;
}

class Line {
  attempts = 0;
  connection!: ConnectionContext;
  private ended = Promise.withResolvers<undefined>();

  readonly run = async (connection: ConnectionContext): Promise<void> => {
    this.attempts += 1;
    this.connection = connection;
    this.ended = Promise.withResolvers<undefined>();
    connection.signal.addEventListener('abort', () => {
      this.ended.reject(connection.signal.reason);
    });
    await this.ended.promise;
  };

  async drop(error?: unknown): Promise<void> {
    if (error === undefined) {
      this.ended.resolve(undefined);
    } else {
      this.ended.reject(error);
    }
    await vi.advanceTimersByTimeAsync(0);
  }
}

const metric = async (app: Application, name: string): Promise<string[]> =>
  (await app.get(MetricsRegistry).render())
    .split('\n')
    .filter((line) => line.startsWith(`${name}{`));

describe('provideConnection()', () => {
  it('connects again when the connection ends or fails', async () => {
    const line = new Line();
    const app = await started(
      provideConnection({ name: 'feed', run: line.run }),
    );
    const status = (): ConnectionStatus | undefined =>
      app.get(Connections).status('feed');
    const began = new Date();
    expect(status()).toEqual({
      name: 'feed',
      state: 'connecting',
      since: began,
      lastError: undefined,
    });

    await vi.advanceTimersByTimeAsync(10);
    line.connection.up();
    expect(status()).toMatchObject({
      state: 'up',
      since: new Date(began.getTime() + 10),
    });

    await line.drop();
    expect(status()).toMatchObject({
      state: 'waiting',
      lastError: { message: 'The connection ended.' },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(status()?.state).toBe('connecting');
    expect(line.attempts).toBe(2);

    line.connection.up();
    await line.drop('unplugged');
    expect(status()?.lastError?.message).toBe('unplugged');
    expect(await metric(app, 'connection_drops_total')).toEqual([
      expect.stringMatching(/connection="feed".* 2$/),
    ]);
  });

  it('waits longer after each failure, until it was up for a while', async () => {
    const line = new Line();
    await started(
      provideConnection({
        name: 'feed',
        backoff: { from: '1s', to: '4s' },
        settledAfter: '10s',
        run: line.run,
      }),
    );
    const waits = async (ms: number): Promise<void> => {
      const { attempts } = line;
      await line.drop(new Error('refused'));
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(line.attempts).toBe(attempts);
      await vi.advanceTimersByTimeAsync(1);
      expect(line.attempts).toBe(attempts + 1);
    };

    await waits(1000);
    await waits(2000);
    await waits(4000);
    await waits(4000);

    line.connection.up();
    await vi.advanceTimersByTimeAsync(9999);
    await waits(4000);

    line.connection.up();
    await vi.advanceTimersByTimeAsync(10_000);
    await waits(1000);
    await waits(2000);
  });

  it('drops a connection that is silent for too long', async () => {
    const line = new Line();
    const app = await started(
      provideConnection({ name: 'feed', silentAfter: '2m', run: line.run }),
    );
    const status = (): ConnectionStatus | undefined =>
      app.get(Connections).status('feed');
    const first = line.connection;

    first.alive();
    expect(status()?.state).toBe('up');
    await vi.advanceTimersByTimeAsync(119_999);
    first.alive();
    await vi.advanceTimersByTimeAsync(119_999);
    expect(first.signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(first.signal.aborted).toBe(true);
    expect(status()).toMatchObject({
      state: 'waiting',
      lastError: { message: 'The connection was silent for 120 seconds.' },
    });

    first.alive();
    expect(status()?.state).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1000);
    expect(line.attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(line.connection.signal.aborted).toBe(true);
  });

  it('gives up on a silent one that ignores its signal', async () => {
    let attempts = 0;
    await started(
      provideConnection({
        name: 'feed',
        silentAfter: '1m',
        run: ({ up }) => {
          attempts += 1;
          up();
          return attempts === 1
            ? new Promise(() => undefined)
            : Promise.reject(new Error('gone'));
        },
      }),
    );

    await vi.advanceTimersByTimeAsync(64_999);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(2);
    expect(logged).toContainEqual(
      expect.stringContaining('still running although its signal aborted'),
    );
  });

  it('logs when the connection changes, not each attempt', async () => {
    const line = new Line();
    await started(provideConnection({ name: 'feed', run: line.run }));
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await line.drop(new Error('refused'));
      await vi.advanceTimersByTimeAsync(60_000);
    }
    line.connection.up();
    line.connection.up();
    await line.drop();
    await vi.advanceTimersByTimeAsync(60_000);
    await line.drop();

    expect(logged).toEqual([
      'feed: Could not connect',
      'feed: Connected',
      'feed: Connection lost',
    ]);
  });

  it.each(['connecting', 'up', 'waiting'] as const)(
    'stops with the application while it is %s',
    async (state) => {
      const line = new Line();
      const app = await started(
        provideConnection({ name: 'feed', run: line.run }),
      );
      const connections = app.get(Connections);
      if (state !== 'connecting') {
        line.connection.up();
      }
      if (state === 'waiting') {
        await line.drop();
      }
      expect(connections.status('feed')?.state).toBe(state);

      await app.stop();
      await vi.advanceTimersByTimeAsync(120_000);

      expect(connections.status('feed')?.state).toBe('stopped');
      expect(line.attempts).toBe(1);
      expect(logged).not.toContain('feed: Could not connect');
    },
  );

  it('is part of readiness only when asked', async () => {
    const line = new Line();
    const app = await started(
      provideConnection({ name: 'quiet', run: new Line().run }),
      provideConnection({ name: 'feed', readiness: true, run: line.run }),
    );
    const health = app.get(HealthService);

    expect(await health.readiness()).toMatchObject({
      status: 'down',
      checks: {
        'connection:feed': { error: 'It is connecting, not up.' },
      },
    });
    line.connection.up();
    const report = await health.readiness();
    expect(report.status).toBe('up');
    expect(Object.keys(report.checks)).toEqual(['connection:feed']);
  });

  it('does not connect for a command', async () => {
    const line = new Line();
    const app = createApplication({
      providers: [
        provideConfigValues({ logging: { level: 'silent' } }),
        provide(COMMAND_MODE, { useValue: true }),
        provideConnection({ name: 'feed', run: line.run }),
      ],
    });
    apps.push(app);
    await app.start();
    expect(line.attempts).toBe(0);
  });

  it('refuses times that make no sense', () => {
    const { run } = new Line();
    const connection = (options: object) => () =>
      provideConnection({ name: 'feed', run, ...options });

    expect(connection({ backoff: { from: 0 } })).toThrow(
      'Connection "feed" needs a backoff.from above 0.',
    );
    expect(connection({ backoff: { from: '2m', to: '1m' } })).toThrow(
      'backoff.to that is shorter than its backoff.from',
    );
    expect(connection({ backoff: { from: '2m' } })).not.toThrow();
    expect(connection({ silentAfter: 0 })).toThrow('silentAfter above 0');
    expect(connection({ settledAfter: 'soon' })).toThrow(
      'Invalid connection "feed" settledAfter "soon"',
    );
  });
});

describe('Connections', () => {
  it('starts and stops connections while the application runs', async () => {
    const [first, second] = [new Line(), new Line()];
    const app = await started();
    const connections = app.get(Connections);
    const stop = connections.start({ name: 'one', run: first.run });
    connections.start({ name: 'two', run: second.run });
    first.connection.up();

    expect(
      connections.status().map(({ name, state }) => [name, state]),
    ).toEqual([
      ['one', 'up'],
      ['two', 'connecting'],
    ]);
    expect(connections.status('three')).toBeUndefined();
    expect(await metric(app, 'connection_up')).toEqual([
      expect.stringMatching(/connection="one".* 1$/),
      expect.stringMatching(/connection="two".* 0$/),
    ]);
    expect(() => connections.start({ name: 'one', run: first.run })).toThrow(
      'A connection named "one" is already running.',
    );

    await stop();
    expect(first.connection.signal.aborted).toBe(true);
    expect(connections.status('one')?.state).toBe('stopped');
    expect(await metric(app, 'connection_up')).toHaveLength(1);

    connections.start({ name: 'one', run: first.run });
    expect(connections.status('one')?.state).toBe('connecting');

    await app.stop();
    expect(connections.status().map(({ state }) => state)).toEqual([
      'stopped',
      'stopped',
    ]);
    expect(() => connections.start({ name: 'late', run: first.run })).toThrow(
      'the application is stopping',
    );
  });

  it('starts a name again as soon as it is stopped, once the old one has ended', async () => {
    const app = await started();
    const connections = app.get(Connections);
    const state = (): string | undefined => connections.status('device')?.state;
    const goodbyes: PromiseWithResolvers<undefined>[] = [];
    const running: number[] = [];
    let attempts = 0;
    const device = {
      name: 'device',
      run: async ({ signal, up }: ConnectionContext): Promise<void> => {
        attempts += 1;
        running.push(attempts);
        up();
        const goodbye = Promise.withResolvers<undefined>();
        goodbyes.push(goodbye);
        await new Promise((resolve) => {
          signal.addEventListener('abort', resolve);
        });
        await goodbye.promise;
        running.shift();
      },
    };

    const stopFirst = connections.start(device);
    expect(state()).toBe('up');
    const first = stopFirst();
    expect(state()).toBe('stopping');

    const stopSecond = connections.start(device);
    expect(state()).toBe('connecting');
    const second = stopSecond();
    expect(state()).toBe('stopping');
    connections.start(device);
    expect(() => connections.start(device)).toThrow('is already running');
    await vi.advanceTimersByTimeAsync(5000);
    expect(running).toEqual([1]);
    expect(state()).toBe('connecting');
    expect(logged.at(-1)).toContain('Waiting for the connection of the same');

    goodbyes[0].resolve(undefined);
    await Promise.all([first, second]);
    await vi.advanceTimersByTimeAsync(0);
    expect(running).toEqual([2]);
    expect(state()).toBe('up');

    const stopping = app.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(state()).toBe('stopping');
    goodbyes[1].resolve(undefined);
    await stopping;
    expect(state()).toBe('stopped');
  });

  it('waits for an old one when the application stops before it has ended', async () => {
    const app = await started();
    const connections = app.get(Connections);
    const goodbye = Promise.withResolvers<undefined>();
    const run = async (): Promise<void> => {
      await goodbye.promise;
    };
    void connections.start({ name: 'device', run })();
    connections.start({ name: 'device', run });

    let isStopped = false;
    const stopping = app.stop().then(() => (isStopped = true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(isStopped).toBe(false);
    goodbye.resolve(undefined);
    await stopping;
  });

  it('forgets what was stopped after 5 minutes, but not what has its name', async () => {
    const app = await started();
    const connections = app.get(Connections);
    const names = (): string[] => connections.status().map(({ name }) => name);
    for (const name of ['one', 'two']) {
      const line = new Line();
      const stop = connections.start({ name, run: line.run });
      line.connection.up();
      await line.drop();
      await stop();
    }
    await vi.advanceTimersByTimeAsync(60_000);
    connections.start({ name: 'two', run: new Line().run });

    expect(names()).toEqual(['one', 'two']);
    expect(await metric(app, 'connection_drops_total')).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(names()).toEqual(['two']);
    expect(connections.status('one')).toBeUndefined();
    expect(await metric(app, 'connection_drops_total')).toEqual([
      expect.stringMatching(/connection="two".* 1$/),
    ]);
  });

  it('counts connections with the same metricLabel together', async () => {
    const app = await started();
    const lines = [new Line(), new Line(), new Line()];
    lines.forEach((line, index) => {
      app.get(Connections).start({
        name: `device-${index}`,
        metricLabel: 'device',
        run: line.run,
      });
      line.connection.up();
    });
    await lines[0].drop();

    expect(await metric(app, 'connection_up')).toEqual([
      expect.stringMatching(/connection="device".* 2$/),
    ]);
    expect(await metric(app, 'connection_drops_total')).toEqual([
      expect.stringMatching(/connection="device".* 1$/),
    ]);
  });

  it('runs in the injection context, and outside the request that starts it', async () => {
    const Request = new AsyncContext<string>('request');
    const app = await started();
    const seen: unknown[] = [];

    Request.run('one', () =>
      app.get(Connections).start({
        name: 'feed',
        run: () => {
          seen.push(Request.get(), inject(Connections));
          return Promise.resolve();
        },
      }),
    );
    await vi.advanceTimersByTimeAsync(0);

    expect(seen).toEqual([undefined, app.get(Connections)]);
  });
});
