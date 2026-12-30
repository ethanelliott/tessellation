import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ApplicationConfig,
  bootstrapApplication,
  LOG_SINK,
  type LogRecord,
  onStart,
  provide,
  provideConfig,
  type Provider,
  retry,
} from '../../index.js';

function captureLogs(): { records: LogRecord[]; provider: Provider } {
  const records: LogRecord[] = [];
  return {
    records,
    provider: provide(LOG_SINK, {
      useValue: { write: (record) => records.push(record) },
    }),
  };
}

const SIGNAL = 'SIGUSR2';

describe('bootstrapApplication', () => {
  let exit: ReturnType<typeof vi.spyOn>;
  const listenersBefore = process.listenerCount(SIGNAL);
  const exceptionListenersBefore = process.listenerCount('uncaughtException');
  const rejectionListenersBefore = process.listenerCount('unhandledRejection');

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    process.exitCode = 0;
    exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.exitCode = 0;
    expect(process.listenerCount(SIGNAL)).toBe(listenersBefore);
    expect(process.listenerCount('uncaughtException')).toBe(
      exceptionListenersBefore,
    );
    expect(process.listenerCount('unhandledRejection')).toBe(
      rejectionListenersBefore,
    );
  });

  function lastListener(
    event: 'uncaughtException' | 'unhandledRejection',
  ): (error: unknown, origin?: string) => void {
    return process.listeners(event).at(-1) as (
      error: unknown,
      origin?: string,
    ) => void;
  }

  it('stops on a signal while a start hook still waits', async () => {
    const logs = captureLogs();
    const started = bootstrapApplication({
      signals: [SIGNAL],
      providers: [
        logs.provider,
        onStart(async ({ signal }) => {
          process.emit(SIGNAL, SIGNAL);
          await retry(() => Promise.reject(new Error('refused')), {
            attempts: 100,
            signal,
          });
        }),
      ],
    });
    const app = await started;
    await app.stop();

    expect(app.state).toBe('stopped');
    expect(process.exitCode).toBe(0);
    expect(logs.records.map((r) => r.message)).toEqual([
      'Starting',
      'Received signal; shutting down',
      'Stopping',
      'Stopped',
    ]);
  });

  it('starts the application and stops it on a signal', async () => {
    const shutdown = vi.fn();
    const logs = captureLogs();
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      providers: [logs.provider, onStart(() => shutdown)],
    });
    expect(app.state).toBe('running');

    process.emit(SIGNAL, SIGNAL);
    await app.stop();

    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(app.state).toBe('stopped');
    expect(logs.records.map((r) => r.message)).toEqual([
      'Starting',
      'Started',
      'Received signal; shutting down',
      'Stopping',
      'Stopped',
    ]);
    expect(logs.records[2]?.fields).toEqual({ signal: SIGNAL });
    expect(process.exitCode).toBe(0);
    expect(exit).not.toHaveBeenCalled();
  });

  it('exits when something is still open after it stopped', async () => {
    const open = vi
      .spyOn(process, 'getActiveResourcesInfo')
      .mockReturnValue(['Timeout', 'TCPSocketWrap', 'Timeout']);
    const logs = captureLogs();
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      providers: [logs.provider],
    });

    process.emit(SIGNAL, SIGNAL);
    await app.stop();
    await vi.advanceTimersByTimeAsync(4000);
    expect(exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);

    expect(open).toHaveBeenCalled();
    expect(exit).toHaveBeenCalledExactlyOnceWith();
    expect(logs.records.at(-1)).toMatchObject({
      level: 'warn',
      message: 'Stopped, but something is still open; exiting',
      fields: { open: ['Timeout', 'TCPSocketWrap'] },
    });
  });

  it('exits with code 1 when a hook failed and something is still open', async () => {
    const logs = captureLogs();
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      providers: [
        logs.provider,
        onStart(() => () => {
          throw new Error('boom');
        }),
      ],
    });

    process.emit(SIGNAL, SIGNAL);
    await expect(app.stop()).rejects.toThrow('boom');
    await vi.advanceTimersByTimeAsync(5000);

    expect(logs.records.map((r) => r.message).slice(-2)).toEqual([
      'Application did not shut down cleanly',
      'Stopped, but something is still open; exiting',
    ]);
    expect(process.exitCode).toBe(1);
    expect(exit).toHaveBeenCalledExactlyOnceWith();
  });

  it('leaves the process alone when stopped programmatically', async () => {
    const app = await bootstrapApplication({ signals: [SIGNAL] });

    await app.stop();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(exit).not.toHaveBeenCalled();
  });

  it('removes signal listeners when stopped programmatically', async () => {
    const app = await bootstrapApplication({ signals: [SIGNAL] });

    expect(process.listenerCount(SIGNAL)).toBe(listenersBefore + 1);
    await app.stop();
  });

  it('exits immediately on a second signal', async () => {
    const gate: PromiseWithResolvers<void> = Promise.withResolvers();
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      providers: [onStart(() => () => gate.promise)],
    });

    process.emit(SIGNAL, SIGNAL);
    process.emit(SIGNAL, SIGNAL);

    expect(exit).toHaveBeenCalledWith(1);
    gate.resolve();
    await app.stop();
  });

  it('sets the exit code and rethrows when startup fails', async () => {
    await expect(
      bootstrapApplication({
        signals: [SIGNAL],
        providers: [
          onStart(() => {
            throw new Error('boom');
          }),
        ],
      }),
    ).rejects.toThrow('boom');

    expect(process.exitCode).toBe(1);
  });

  it('exits when shutdown times out', async () => {
    const logs = captureLogs();
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      providers: [
        provideConfig(ApplicationConfig, { shutdownTimeout: 10 }),
        logs.provider,
        onStart(() => () => new Promise(() => undefined)),
      ],
    });

    process.emit(SIGNAL, SIGNAL);
    await expect(app.stop()).rejects.toThrow();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));

    expect(process.exitCode).toBe(1);
    const failure = logs.records.find((r) => r.level === 'error');
    expect(failure?.message).toBe('Application did not shut down cleanly');
    expect(failure?.fields['err']).toBeInstanceOf(Error);
    process.removeAllListeners(SIGNAL);
  });

  it('treats a signal during startup as a clean shutdown', async () => {
    const gate: PromiseWithResolvers<void> = Promise.withResolvers();
    const logs = captureLogs();
    const starting = bootstrapApplication({
      signals: [SIGNAL],
      providers: [
        logs.provider,
        onStart(async () => {
          await gate.promise;
        }),
      ],
    });
    await new Promise((resolve) => setImmediate(resolve));

    process.emit(SIGNAL, SIGNAL);
    gate.resolve();
    const app = await starting;
    await app.stop();

    expect(app.state).toBe('stopped');
    expect(process.exitCode).toBe(0);
    expect(exit).not.toHaveBeenCalled();
  });

  it('logs an uncaught exception, shuts down, then exits with code 1', async () => {
    const shutdown = vi.fn();
    const logs = captureLogs();
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      providers: [logs.provider, onStart(() => shutdown)],
    });

    lastListener('uncaughtException')(
      new Error('boom', { cause: new Error('root cause') }),
      'uncaughtException',
    );
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));

    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(app.state).toBe('stopped');
    expect(process.exitCode).toBe(1);
    const fatal = logs.records.find((record) => record.level === 'fatal');
    expect(fatal?.message).toBe('Uncaught error; shutting down');
    expect(fatal?.fields).toMatchObject({ origin: 'uncaughtException' });
    expect((fatal?.fields['err'] as Error).message).toBe('boom');
  });

  it('treats an unhandled rejection the same way', async () => {
    const logs = captureLogs();
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      providers: [logs.provider],
    });

    lastListener('unhandledRejection')(new Error('forgotten await'));
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));

    expect(app.state).toBe('stopped');
    expect(
      logs.records.find((record) => record.level === 'fatal')?.fields,
    ).toMatchObject({ origin: 'unhandledRejection' });
  });

  it('exits immediately on a second uncaught error', async () => {
    const gate: PromiseWithResolvers<void> = Promise.withResolvers();
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      providers: [onStart(() => () => gate.promise)],
    });
    const listener = lastListener('uncaughtException');

    listener(new Error('first'), 'uncaughtException');
    expect(exit).not.toHaveBeenCalled();
    listener(new Error('second'), 'uncaughtException');
    expect(exit).toHaveBeenCalledWith(1);

    gate.resolve();
    await app.stop();
  });

  it('leaves uncaught errors alone with handleUncaughtErrors: false', async () => {
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      handleUncaughtErrors: false,
    });

    expect(process.listenerCount('uncaughtException')).toBe(
      exceptionListenersBefore,
    );
    await app.stop();
  });
});
