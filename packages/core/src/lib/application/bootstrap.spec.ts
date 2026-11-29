import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bootstrapApplication, onShutdown, onStart } from '../../index.js';

const SIGNAL = 'SIGUSR2';

describe('bootstrapApplication', () => {
  let exit: ReturnType<typeof vi.spyOn>;
  let consoleError: ReturnType<typeof vi.spyOn>;
  const listenersBefore = process.listenerCount(SIGNAL);

  beforeEach(() => {
    exit = vi
      .spyOn(process, 'exit')
      .mockImplementation(() => undefined as never);
    consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
    expect(process.listenerCount(SIGNAL)).toBe(listenersBefore);
  });

  it('starts the application and stops it on a signal', async () => {
    const shutdown = vi.fn();
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      providers: [onShutdown(shutdown)],
    });
    expect(app.state).toBe('running');

    process.emit(SIGNAL, SIGNAL);
    await app.stop();

    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(app.state).toBe('stopped');
    expect(process.exitCode).toBeUndefined();
    expect(exit).not.toHaveBeenCalled();
  });

  it('removes signal listeners when stopped programmatically', async () => {
    const app = await bootstrapApplication({ signals: [SIGNAL] });

    expect(process.listenerCount(SIGNAL)).toBe(listenersBefore + 1);
    await app.stop();
  });

  it('exits immediately on a second signal', async () => {
    const gate = Promise.withResolvers<void>();
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      providers: [onShutdown(() => gate.promise)],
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
    const app = await bootstrapApplication({
      signals: [SIGNAL],
      shutdownTimeout: 10,
      providers: [onShutdown(() => new Promise(() => undefined))],
    });

    process.emit(SIGNAL, SIGNAL);
    await app.stop().catch(() => undefined);
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));

    expect(process.exitCode).toBe(1);
    expect(consoleError).toHaveBeenCalled();
    // The timed-out shutdown never reaches the injector, so clean up here.
    process.removeAllListeners(SIGNAL);
  });
});
