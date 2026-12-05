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
}

/**
 * Creates and starts an application, and wires it to the process:
 *
 * - SIGTERM or SIGINT stops the application gracefully. A second signal
 *   exits immediately.
 * - If startup or shutdown fails, `process.exitCode` is set to 1.
 * - If shutdown times out, the process exits with code 1, since whatever
 *   did not finish may keep it alive.
 *
 * Resolves once the application is running; rejects if it fails to start.
 * A signal during startup is a normal shutdown, not a failure: it resolves
 * with the stopped application and leaves the exit code at 0.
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
  let signalled = false;

  const onSignal = (signal: NodeJS.Signals): void => {
    const log = logger(app);
    if (signalled) {
      log.fatal('Received signal again; exiting immediately', { signal });
      process.exit(1);
    }
    signalled = true;
    log.info('Received signal; shutting down', { signal });

    app.stop().catch((error: unknown) => {
      log.error('Application did not shut down cleanly', { err: error });
      process.exitCode = 1;
      if (error instanceof ShutdownTimeoutError) {
        process.exit(1);
      }
    });
  };

  const removeListeners = (): void => {
    for (const signal of signals) {
      process.off(signal, onSignal);
    }
  };

  for (const signal of signals) {
    process.on(signal, onSignal);
  }
  // Registered first, so it runs last: listeners stay until shutdown is done.
  app.injector.get(DestroyRef).onDestroy(removeListeners);

  try {
    await app.start();
  } catch (error) {
    removeListeners();
    if (signalled && error instanceof ApplicationStateError) {
      // Stopped by a signal before it finished starting, such as a rollout
      // replacing a pod that was still starting.
      return app;
    }
    process.exitCode = 1;
    throw error;
  }

  return app;
}

/** The application logger, or a stand-in if logging cannot be set up. */
function logger(app: Application): Pick<Logger, 'info' | 'error' | 'fatal'> {
  try {
    return app.injector.get(Logger).child('application');
  } catch {
    const write = (message: string, fields?: object | Error): void =>
      console.error(message, fields);
    return { info: write, error: write, fatal: write };
  }
}
