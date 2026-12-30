import cluster from 'node:cluster';
import { availableParallelism } from 'node:os';

import { COMMAND_MODE } from '../commands/command-mode.js';
import { runCommand } from '../commands/run-command.js';
import { DestroyRef } from '../di/injector.js';
import { provide } from '../di/provide.js';
import { Logger } from '../logging/logger.js';
import { superviseApplication } from '../processes/supervise-application.js';
import { supervisedProcess } from '../processes/supervised-process.js';
import { warnAboutMissingProviders } from '../provider-check/provider-check.js';
import { withTimeout } from '../util/timeout.js';
import { ApplicationConfig } from './application-config.js';
import {
  type Application,
  type ApplicationOptions,
  ApplicationStateError,
  createApplication,
  ShutdownTimeoutError,
} from './application.js';
import { type GuardOptions, ProcessGuard } from './process-guard.js';

export interface BootstrapOptions extends ApplicationOptions {
  /** Signals that trigger a graceful shutdown. Defaults to SIGTERM and SIGINT. */
  signals?: readonly NodeJS.Signals[];
  /**
   * Log uncaught errors as fatal, shut down gracefully, then exit with code 1.
   * Defaults to true.
   */
  handleUncaughtErrors?: boolean;
  /**
   * The process's arguments. With `run` first, the application runs the
   * command that follows, from `provideCommand()`, instead of serving.
   * Defaults to `process.argv.slice(2)`.
   */
  args?: readonly string[];
}

/**
 * Creates and starts an application, stopping it gracefully on a signal. A
 * second signal exits immediately. Failed startup or shutdown sets exit code 1.
 * A process that something still keeps running 5 seconds after it stopped on a
 * signal logs a warning and exits.
 *
 * With `application.processes` above 1, this process starts that many copies
 * of itself, which run the application, and replaces one that exits. Here it
 * then never returns: code after it runs only in the copies.
 *
 * With the arguments `run <command>` it runs one command from
 * `provideCommand()`, sets the exit code and returns the stopped application.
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
  const [first, ...command] = options.args ?? process.argv.slice(2);
  if (first === 'run') {
    return bootstrapCommand(options, command);
  }
  const app = createApplication(options);
  const supervised = supervisedProcess();
  const guarding = guardOptions(options);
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
    if ((supervised?.number ?? 1) === 1) {
      void warnAboutMissingProviders(app, app.get(Logger).child('application'));
    }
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

async function bootstrapCommand(
  options: BootstrapOptions,
  args: readonly string[],
): Promise<Application> {
  const app = createApplication({
    ...options,
    providers: [
      ...(options.providers ?? []),
      provide(COMMAND_MODE, { useValue: true }),
    ],
  });
  const interrupted = new AbortController();
  const finished = Promise.withResolvers<undefined>();
  const guard = new ProcessGuard(
    async () => {
      interrupted.abort();
      if (app.state === 'starting') {
        void app.stop();
      }
      await withinShutdown(app, finished.promise);
    },
    {
      ...guardOptions(options),
      log: () => logger(app),
      exitOnRepeat: true,
    },
  );
  guard.install();
  try {
    const code = await runCommand(app, args, { signal: interrupted.signal });
    if (code !== 0) {
      process.exitCode = code;
    }
  } catch (error) {
    process.exitCode = 1;
    throw error;
  } finally {
    try {
      await app.stop();
    } finally {
      finished.resolve(undefined);
      guard.remove();
    }
  }
  return app;
}

async function withinShutdown(
  app: Application,
  finished: Promise<undefined>,
): Promise<void> {
  const { shutdownTimeout } = app.injector.get(ApplicationConfig);
  const timeout = shutdownTimeout === 0 ? Infinity : shutdownTimeout;
  await withTimeout(finished, timeout, () => new ShutdownTimeoutError(timeout));
}

function guardOptions(
  options: BootstrapOptions,
): Pick<GuardOptions, 'handleErrors' | 'signals'> {
  return {
    signals: options.signals ?? ['SIGTERM', 'SIGINT'],
    handleErrors: options.handleUncaughtErrors ?? true,
  };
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

function logger(
  app: Application,
): Pick<Logger, 'info' | 'warn' | 'error' | 'fatal'> {
  try {
    return app.injector.get(Logger).child('application');
    // eslint-disable-next-line tessellation/require-error-cause -- with no Logger, the application failed before providing one; that failure is what gets reported.
  } catch {
    const write = (message: string, fields?: object | Error): void =>
      // eslint-disable-next-line no-console -- the fallback when there is no Logger.
      console.error(message, fields);
    return { info: write, warn: write, error: write, fatal: write };
  }
}
