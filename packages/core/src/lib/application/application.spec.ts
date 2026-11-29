import { describe, expect, it, vi } from 'vitest';

import {
  Application,
  ApplicationStateError,
  createApplication,
  DestroyRef,
  inject,
  InjectionToken,
  onShutdown,
  onStart,
  provide,
  ShutdownTimeoutError,
} from '../../index.js';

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

  it('stops: shutdown hooks in reverse order, then the injector', async () => {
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
        onStart(() => inject(Resource)),
        onShutdown(() => {
          log.push('first');
        }),
        onShutdown(() => {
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
    const app = createApplication({ providers: [onShutdown(hook)] });
    await app.start();

    expect(app.stop()).toBe(app.stop());
    await app.stop();
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it('skips shutdown hooks when stopped before starting', async () => {
    const hook = vi.fn();
    const app = createApplication({ providers: [onShutdown(hook)] });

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
        }),
        onStart(() => {
          throw new Error('cannot connect');
        }),
        onStart(() => {
          log.push('start c');
        }),
        onShutdown(() => {
          log.push('shutdown');
        }),
      ],
    });

    await expect(app.start()).rejects.toThrow('cannot connect');

    expect(log).toEqual(['start a', 'shutdown']);
    expect(app.state).toBe('failed');
    expect(app.injector.destroyed).toBe(true);
  });

  it('reports both errors when startup and cleanup fail', async () => {
    const app = createApplication({
      providers: [
        onStart(() => {
          throw new Error('start');
        }),
        onShutdown(() => {
          throw new Error('cleanup');
        }),
      ],
    });

    const error: unknown = await app.start().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AggregateError);
    expect(
      (error as AggregateError).errors.map((e: Error) => e.message),
    ).toEqual(['start', 'cleanup']);
  });

  it('skips remaining start hooks when stopped during startup', async () => {
    const log: string[] = [];
    const gate = Promise.withResolvers<void>();
    const app = createApplication({
      providers: [
        onStart(async () => {
          log.push('start a');
          await gate.promise;
        }),
        onStart(() => {
          log.push('start b');
        }),
        onShutdown(() => {
          log.push('shutdown');
        }),
      ],
    });

    const started = app.start();
    const stopped = app.stop();
    expect(app.state).toBe('starting');
    gate.resolve();

    await expect(started).rejects.toThrow('stopped during startup');
    await stopped;
    expect(log).toEqual(['start a', 'shutdown']);
    expect(app.state).toBe('stopped');
  });

  it('runs every shutdown step and reports all failures', async () => {
    const ran = vi.fn();
    const app = createApplication({
      providers: [
        onShutdown(() => {
          throw new Error('hook a');
        }),
        onShutdown(ran),
        onStart(() =>
          inject(DestroyRef).onDestroy(() => {
            throw new Error('destroy');
          }),
        ),
        onShutdown(() => {
          throw new Error('hook b');
        }),
      ],
    });
    await app.start();

    const error: unknown = await app.stop().catch((e: unknown) => e);

    expect(ran).toHaveBeenCalled();
    expect(
      (error as AggregateError).errors.map((e: Error) => e.message),
    ).toEqual(['hook b', 'hook a', 'destroy']);
    expect(app.state).toBe('stopped');
  });

  it('rejects with ShutdownTimeoutError when shutdown takes too long', async () => {
    const app = createApplication({
      shutdownTimeout: 20,
      providers: [onShutdown(() => new Promise(() => undefined))],
    });
    await app.start();

    await expect(app.stop()).rejects.toThrow(ShutdownTimeoutError);
    expect(app.state).toBe('stopped');
  });

  it('stops with await using', async () => {
    const hook = vi.fn();
    {
      await using app = createApplication({ providers: [onShutdown(hook)] });
      await app.start();
    }

    expect(hook).toHaveBeenCalledTimes(1);
  });
});
