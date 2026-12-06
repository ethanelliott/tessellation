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
  const guard = new ProcessGuard(app, {
    signals: options.signals ?? ['SIGTERM', 'SIGINT'],
    handleErrors: options.handleUncaughtErrors ?? true,
  });
  guard.install();
  app.injector.get(DestroyRef).onDestroy(guard.remove);

  try {
    await app.start();
  } catch (error) {
    guard.remove();
    if (guard.signalled && error instanceof ApplicationStateError) {
      return app;
    }
    process.exitCode = 1;
    throw error;
  }

  return app;
}

/** Stops the application on signals and uncaught errors, then exits. */
class ProcessGuard {
  /** Whether a signal or a crash has started a shutdown. */
  signalled = false;
  private crashed = false;

  constructor(
    private readonly app: Application,
    private readonly options: {
      readonly signals: readonly NodeJS.Signals[];
      readonly handleErrors: boolean;
    },
  ) {}

  install(): void {
    for (const signal of this.options.signals) {
      process.on(signal, this.onSignal);
    }
    if (this.options.handleErrors) {
      process.on('uncaughtException', this.onUncaught);
      process.on('unhandledRejection', this.onRejection);
    }
  }

  readonly remove = (): void => {
    for (const signal of this.options.signals) {
      process.off(signal, this.onSignal);
    }
    if (this.options.handleErrors) {
      process.off('uncaughtException', this.onUncaught);
      process.off('unhandledRejection', this.onRejection);
    }
  };

  private readonly onSignal = (signal: NodeJS.Signals): void => {
    const log = logger(this.app);
    if (this.signalled) {
      log.fatal('Received signal again; exiting immediately', { signal });
      this.exit();
      return;
    }
    this.signalled = true;
    log.info('Received signal; shutting down', { signal });

    this.app.stop().catch((error: unknown) => {
      log.error('Application did not shut down cleanly', { err: error });
      process.exitCode = 1;
      if (error instanceof ShutdownTimeoutError) {
        this.exit();
      }
    });
  };

  private readonly onUncaught = (error: unknown, origin: string): void => {
    const log = logger(this.app);
    if (this.crashed) {
      log.fatal('Another uncaught error during shutdown; exiting now', {
        origin,
        err: error,
      });
      this.exit();
      return;
    }
    this.crashed = true;
    this.signalled = true;
    process.exitCode = 1;
    log.fatal('Uncaught error; shutting down', { origin, err: error });
    this.app
      .stop()
      .catch((caughtError: unknown) => {
        log.error('Application did not shut down cleanly', {
          err: caughtError,
        });
      })
      .finally(() => {
        this.exit();
      });
  };

  private readonly onRejection = (reason: unknown): void => {
    this.onUncaught(reason, 'unhandledRejection');
  };

  private exit(): void {
    this.remove();
    process.exit(1);
  }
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
