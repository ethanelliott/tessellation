import cluster from 'node:cluster';
import { availableParallelism } from 'node:os';

import { DestroyRef } from '../di/injector.js';
import { Logger } from '../logging/logger.js';
import { superviseApplication } from '../processes/supervise-application.js';
import { supervisedProcess } from '../processes/supervised-process.js';
import { ApplicationConfig } from './application-config.js';
import {
  type Application,
  type ApplicationOptions,
  ApplicationStateError,
  createApplication,
} from './application.js';
import { ProcessGuard } from './process-guard.js';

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
 * With `application.processes` above 1, this process starts that many copies
 * of itself, which run the application, and replaces one that exits. Here it
 * then never returns: code after it runs only in the copies.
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
  const supervised = supervisedProcess();
  const guarding = {
    signals: options.signals ?? (['SIGTERM', 'SIGINT'] as const),
    handleErrors: options.handleUncaughtErrors ?? true,
  };
  const guard = new ProcessGuard(() => app.stop(), {
    ...guarding,
    log: () => logger(app),
    exitOnRepeat: supervised === undefined,
  });
  guard.install();

  try {
    const processes = cluster.isPrimary ? processCount(app) : 1;
    if (processes > 1) {
      guard.remove();
      return await superviseApplication(app, processes, guarding);
    }
    app.injector.get(DestroyRef).onDestroy(() => {
      guard.remove();
      supervised?.leave();
    });
    supervised?.onStop(guard.stop);
    await app.start();
    supervised?.started();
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

function processCount(app: Application): number {
  try {
    const { processes } = app.injector.get(ApplicationConfig);
    return processes === 0 ? availableParallelism() : processes;
    // eslint-disable-next-line tessellation/require-error-cause -- start() reports invalid configuration, along with any other problems.
  } catch {
    return 1;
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
