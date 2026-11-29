import { DestroyRef } from '../di/injector.js';
import {
  type Application,
  type ApplicationOptions,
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
    if (signalled) {
      console.error(`Received ${signal} again; exiting immediately.`);
      process.exit(1);
    }
    signalled = true;

    app.stop().catch((error: unknown) => {
      console.error('Application did not shut down cleanly.', error);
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
    process.exitCode = 1;
    throw error;
  }

  return app;
}
