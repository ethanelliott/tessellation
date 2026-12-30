import { setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  Application,
  ApplicationConfig,
  ApplicationStateError,
  ConfigError,
  createApplication,
  defineConfig,
  DestroyRef,
  inject,
  InjectionToken,
  onStart,
  provide,
  provideConfig,
  provideConfigValues,
  ShutdownTimeoutError,
  type StartContext,
} from '../../index.js';
import { parseDuration } from '../config/settings-schema.js';

const NAME = new InjectionToken<string>('NAME');

describe('Application', () => {
  it('runs start hooks in order, in the injection context', async () => {
    const log: string[] = [];
    const app = createApplication({
      providers: [
        provide(NAME, { useValue: 'db' }),
        onStart(() => {
          log.push(`connect ${inject(NAME)}`);
        }),
        onStart(async () => {
          await Promise.resolve();
          log.push('listen');
        }),
      ],
    });

    expect(app.state).toBe('created');
    const started = app.start();
    expect(app.state).toBe('starting');
    await started;

    expect(log).toEqual(['connect db', 'listen']);
    expect(app.state).toBe('running');
  });

  it('provides itself as Application', async () => {
    let injected: Application | undefined;
    const app = createApplication({
      providers: [
        onStart(() => {
          injected = inject(Application);
        }),
      ],
    });

    await app.start();

    expect(injected).toBe(app);
  });

  it('returns the same promise from repeated start() calls', async () => {
    const hook = vi.fn();
    const app = createApplication({ providers: [onStart(hook)] });

    expect(app.start()).toBe(app.start());
    await app.start();
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('stops: stop hooks in reverse order, then the injector', async () => {
    const log: string[] = [];
    class Resource {
      constructor() {
        inject(DestroyRef).onDestroy(() => {
          log.push('destroy resource');
        });
      }
    }
    const app = createApplication({
      providers: [
        onStart(() => {
          inject(Resource);
        }),
        onStart(() => () => {
          log.push('first');
        }),
        onStart(() => () => {
          log.push('second');
        }),
      ],
    });

    await app.start();
    const stopped = app.stop();
    expect(app.state).toBe('stopping');
    await stopped;

    expect(log).toEqual(['second', 'first', 'destroy resource']);
    expect(app.state).toBe('stopped');
    expect(app.injector.destroyed).toBe(true);
  });

  it('returns the same promise from repeated stop() calls', async () => {
    const hook = vi.fn();
    const app = createApplication({ providers: [onStart(() => hook)] });
    await app.start();

    expect(app.stop()).toBe(app.stop());
    await app.stop();
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('skips stop hooks when stopped before starting', async () => {
    const hook = vi.fn();
    const app = createApplication({ providers: [onStart(() => hook)] });

    await app.stop();

    expect(hook).not.toHaveBeenCalled();
    expect(app.state).toBe('stopped');
    await expect(app.start()).rejects.toThrow(ApplicationStateError);
  });

  it('shuts down and rethrows when a start hook fails', async () => {
    const log: string[] = [];
    const app = createApplication({
      providers: [
        onStart(() => {
          log.push('start a');
          return () => {
            log.push('stop a');
          };
        }),
        onStart(() => {
          throw new Error('cannot connect');
        }),
        onStart(() => {
          log.push('start c');
          return () => {
            log.push('stop c');
          };
        }),
      ],
    });

    await expect(app.start()).rejects.toThrow('cannot connect');

    expect(log).toEqual(['start a', 'stop a']);
    expect(app.state).toBe('failed');
    expect(app.injector.destroyed).toBe(true);
  });

  it('reports both errors when startup and cleanup fail', async () => {
    const app = createApplication({
      providers: [
        onStart(() => () => {
          throw new Error('cleanup');
        }),
        onStart(() => {
          throw new Error('start');
        }),
      ],
    });

    const error: unknown = await app
      .start()
      .catch((caughtError: unknown) => caughtError);

    expect(error).toBeInstanceOf(AggregateError);
    expect(
      (error as AggregateError).errors.map((e: Error) => e.message),
    ).toEqual(['start', 'cleanup']);
  });

  it('skips remaining start hooks when stopped during startup', async () => {
    const log: string[] = [];
    const gate: PromiseWithResolvers<void> = Promise.withResolvers();
    const app = createApplication({
      providers: [
        onStart(async () => {
          log.push('start a');
          await gate.promise;
          return () => {
            log.push('stop a');
          };
        }),
        onStart(() => {
          log.push('start b');
          return () => {
            log.push('stop b');
          };
        }),
      ],
    });

    const started = app.start();
    const stopped = app.stop();
    expect(app.state).toBe('starting');
    gate.resolve();

    await expect(started).rejects.toThrow('stopped during startup');
    await stopped;
    expect(log).toEqual(['start a', 'stop a']);
    expect(app.state).toBe('stopped');
  });

  it.each([
    [
      'the signal itself',
      ({ signal }: StartContext) => sleep(60_000, undefined, { signal }),
    ],
    [
      'an error that the signal caused',
      async ({ signal }: StartContext) => {
        try {
          await sleep(60_000, undefined, { signal });
        } catch (error) {
          throw new Error('Could not connect.', { cause: error });
        }
      },
    ],
  ])('ends a start hook that waits, by %s', async (_how, wait) => {
    const stopped = vi.fn();
    const next = vi.fn();
    const app = createApplication({
      providers: [
        onStart(() => stopped),
        onStart(async (context) => {
          await wait(context);
        }),
        onStart(next),
      ],
    });

    const started = app.start();
    await sleep(5);
    const [start] = await Promise.allSettled([started, app.stop()]);

    expect(start).toMatchObject({
      reason: new ApplicationStateError(
        'Application was stopped during startup.',
      ),
    });
    expect(stopped).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
    expect(app.state).toBe('stopped');
  });

  it('still reports a start hook that fails for its own reason while stopping', async () => {
    const app = createApplication({
      providers: [
        onStart(async () => {
          await sleep(5);
          throw new Error('bad schema');
        }),
      ],
    });

    const [start] = await Promise.allSettled([app.start(), app.stop()]);

    expect(start).toMatchObject({ reason: new Error('bad schema') });
  });

  it('runs every shutdown step and reports all failures', async () => {
    const ran = vi.fn();
    const app = createApplication({
      providers: [
        onStart(() => () => {
          throw new Error('hook a');
        }),
        onStart(() => ran),
        onStart(() => {
          inject(DestroyRef).onDestroy(() => {
            throw new Error('destroy');
          });
        }),
        onStart(() => () => {
          throw new Error('hook b');
        }),
      ],
    });
    await app.start();

    const error: unknown = await app
      .stop()
      .catch((caughtError: unknown) => caughtError);

    expect(ran).toHaveBeenCalled();
    expect(
      (error as AggregateError).errors.map((e: Error) => e.message),
    ).toEqual(['hook b', 'hook a', 'destroy']);
    expect(app.state).toBe('stopped');
  });

  it('rejects with ShutdownTimeoutError when shutdown takes too long', async () => {
    const app = createApplication({
      providers: [
        provideConfig(ApplicationConfig, { shutdownTimeout: 20 }),
        onStart(() => () => new Promise(() => undefined)),
      ],
    });
    await app.start();

    await expect(app.stop()).rejects.toThrow(ShutdownTimeoutError);
    expect(app.state).toBe('stopped');
  });

  it('stops with await using', async () => {
    const hook = vi.fn();
    {
      await using app = createApplication({ providers: [onStart(() => hook)] });
      await app.start();
    }

    expect(hook).toHaveBeenCalledTimes(1);
  });

  describe('configuration', () => {
    const DatabaseConfig = defineConfig(
      'database',
      z.object({ url: z.string() }),
    );

    it('validates configuration before any start hook runs', async () => {
      const startHook = vi.fn();
      const stopHook = vi.fn();
      const app = createApplication({
        providers: [
          provideConfigValues({ database: {}, extra: true }),
          provideConfig(DatabaseConfig),
          onStart(startHook),
          onStart(() => stopHook),
        ],
      });

      const error: unknown = await app
        .start()
        .catch((caughtError: unknown) => caughtError);

      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).issues.map((i) => i.path)).toEqual([
        'database.url',
        'extra',
      ]);
      expect(startHook).not.toHaveBeenCalled();
      expect(stopHook).not.toHaveBeenCalled();
      expect(app.state).toBe('failed');
    });

    it('makes registered sections available to start hooks', async () => {
      let url: string | undefined;
      const app = createApplication({
        providers: [
          provideConfigValues({ database: { url: 'postgres://db' } }),
          provideConfig(DatabaseConfig),
          onStart(() => {
            url = inject(DatabaseConfig).url;
          }),
        ],
      });

      await app.start();

      expect(url).toBe('postgres://db');
      await app.stop();
    });

    it('lets the application section override values from code', async () => {
      const app = createApplication({
        providers: [
          provideConfig(ApplicationConfig, { shutdownTimeout: '1m' }),
          provideConfigValues({ application: { shutdownTimeout: '20ms' } }),
          onStart(() => () => new Promise(() => undefined)),
        ],
      });
      await app.start();

      await expect(app.stop()).rejects.toThrow(
        'Application did not shut down within 20ms.',
      );
    });

    it('waits for the shutdown delay before running stop hooks', async () => {
      const stopHook = vi.fn();
      const app = createApplication({
        providers: [
          provideConfigValues({ application: { shutdownDelay: 40 } }),
          onStart(() => stopHook),
        ],
      });
      await app.start();

      const started = performance.now();
      const stopped = app.stop();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(app.state).toBe('stopping');
      expect(stopHook).not.toHaveBeenCalled();

      await stopped;
      expect(stopHook).toHaveBeenCalled();
      expect(performance.now() - started).toBeGreaterThanOrEqual(35);
    });

    it('skips the shutdown delay when the application never started', async () => {
      const app = createApplication({
        providers: [provideConfig(ApplicationConfig, { shutdownDelay: '1m' })],
      });

      await app.stop();

      expect(app.state).toBe('stopped');
    });

    it('rejects invalid application settings', async () => {
      const app = createApplication({
        providers: [
          provideConfigValues({
            application: { shutdownDelay: 'soon', other: 1 },
          }),
        ],
      });

      const error = (await app
        .start()
        .catch((caughtError: unknown) => caughtError)) as ConfigError;

      expect(error.issues.map((i) => `${i.path}: ${i.message}`)).toEqual([
        'application.shutdownDelay: Expected a duration such as 5000, "500ms", "5s" or "1m".',
        'application.other: Unknown key.',
      ]);
    });

    it('parses durations', () => {
      expect(parseDuration(250)).toBe(250);
      expect(parseDuration('250')).toBe(250);
      expect(parseDuration('250ms')).toBe(250);
      expect(parseDuration('1.5s')).toBe(1500);
      expect(parseDuration(' 2m ')).toBe(120_000);
      expect(parseDuration(-1)).toBeUndefined();
      expect(parseDuration('2h')).toBe(7_200_000);
      expect(parseDuration('180d')).toBe(15_552_000_000);
      expect(parseDuration('5y')).toBeUndefined();
      expect(parseDuration(Infinity)).toBeUndefined();
    });
  });
});
