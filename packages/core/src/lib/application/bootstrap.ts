import { DestroyRef } from '../di/injector.js';
import { Logger } from '../logging/logger.js';
import {
  type Application,
  type ApplicationOptions,
  ApplicationStateError,
  createApplication,
  ShutdownTimeoutError,
} from './application.js';

export interface BootstrapOptions extends ApplicationOptions {
  /** Signals that trigger a graceful shutdown. Defaults to SIGTERM and SIGINT. */
  signals?: readonly NodeJS.Signals[];
  /**
   * Log uncaught errors as fatal, shut down gracefully, then exit with code 1.
   * Defaults to true.
   */
  handleUncaughtErrors?: boolean;
}

/**
 * Creates and starts an application, stopping it gracefully on a signal. A
 * second signal exits immediately. Failed startup or shutdown sets exit code 1.
 *
 * ```ts
 * await bootstrapApplication({
 *   providers: [provideHealthServer(), provideDatabase(url)],
 * });
 * ```
 */
export async function bootstrapApplication(
  options: BootstrapOptions = {},
): Promise<Application> {
  const app = createApplication(options);
  const signals = options.signals ?? ['SIGTERM', 'SIGINT'];
  // An object, so the signal handlers' writes are visible after `await app.start()`.
  const state = { signalled: false };

  const onSignal = (signal: NodeJS.Signals): void => {
    const log = logger(app);
    if (state.signalled) {
      log.fatal('Received signal again; exiting immediately', { signal });
      exit();
      return;
    }
    state.signalled = true;
    log.info('Received signal; shutting down', { signal });

    app.stop().catch((error: unknown) => {
      log.error('Application did not shut down cleanly', { err: error });
      process.exitCode = 1;
      if (error instanceof ShutdownTimeoutError) {
        exit();
      }
    });
  };

  let crashed = false;
  const onUncaught = (error: unknown, origin: string): void => {
    const log = logger(app);
    if (crashed) {
      log.fatal('Another uncaught error during shutdown; exiting now', {
        origin,
        err: error,
      });
      exit();
      return;
    }
    crashed = true;
    state.signalled = true;
    process.exitCode = 1;
    log.fatal('Uncaught error; shutting down', { origin, err: error });
    app
      .stop()
      .catch((caughtError: unknown) => {
        log.error('Application did not shut down cleanly', {
          err: caughtError,
        });
      })
      .finally(exit);
  };
  const onRejection = (reason: unknown): void => {
    onUncaught(reason, 'unhandledRejection');
  };
  const handleErrors = options.handleUncaughtErrors ?? true;
  const exit = (): void => {
    removeListeners();
    process.exit(1);
  };

  const removeListeners = (): void => {
    for (const signal of signals) {
      process.off(signal, onSignal);
    }
    if (handleErrors) {
      process.off('uncaughtException', onUncaught);
      process.off('unhandledRejection', onRejection);
    }
  };

  for (const signal of signals) {
    process.on(signal, onSignal);
  }
  if (handleErrors) {
    process.on('uncaughtException', onUncaught);
    process.on('unhandledRejection', onRejection);
  }
  app.injector.get(DestroyRef).onDestroy(removeListeners);

  try {
    await app.start();
  } catch (error) {
    removeListeners();
    if (state.signalled && error instanceof ApplicationStateError) {
      return app;
    }
    process.exitCode = 1;
    throw error;
  }

  return app;
}

function logger(app: Application): Pick<Logger, 'info' | 'error' | 'fatal'> {
  try {
    return app.injector.get(Logger).child('application');
    // eslint-disable-next-line tessellation/require-error-cause -- with no Logger, the application failed before providing one; that failure is what gets reported.
  } catch {
    const write = (message: string, fields?: object | Error): void =>
      // eslint-disable-next-line no-console -- the fallback when there is no Logger.
      console.error(message, fields);
    return { info: write, error: write, fatal: write };
  }
}
