import { CONFIG_SECTIONS, provideConfig } from '../config/config-section.js';
import { ConfigService } from '../config/config-service.js';
import { runInInjectionContext } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import type { ProvidedIn } from '../di/token.js';
import { Logger } from '../logging/logger.js';
import { LoggingConfig } from '../logging/logging-config.js';
import { withTimeout } from '../util/timeout.js';
import { ApplicationConfig } from './application-config.js';
import { type LifecycleHook, SHUTDOWN_HOOKS, START_HOOKS } from './hooks.js';

/**
 * - `created`: constructed, not started.
 * - `starting`: configuration is validated, then start hooks run.
 * - `running`: every start hook finished. The application is ready.
 * - `stopping`: waiting out the shutdown delay, then running shutdown hooks
 *   and cleanup.
 * - `stopped`: shut down after `stop()`.
 * - `failed`: the configuration was invalid or a start hook threw; the
 *   application has been shut down.
 */
export type ApplicationState =
  'created' | 'starting' | 'running' | 'stopping' | 'stopped' | 'failed';

export interface ApplicationOptions {
  /** Providers for the application's root injector. */
  providers?: readonly Provider[];
  /** Used for the root injector and in error messages. */
  name?: string;
  /**
   * Maximum time shutdown hooks and cleanup may take, in milliseconds, before
   * `stop()` rejects with a `ShutdownTimeoutError`. Does not include the
   * shutdown delay. Defaults to 10 seconds; `Infinity` disables it.
   * `application.shutdownTimeout` in the configuration takes precedence.
   */
  shutdownTimeout?: number;
  /**
   * Time to wait, in milliseconds, after a running application stops being
   * ready and before shutdown hooks run. Gives load balancers (such as a
   * Kubernetes Service) time to stop sending requests. Defaults to 0.
   * `application.shutdownDelay` in the configuration takes precedence.
   */
  shutdownDelay?: number;
}

/** `stop()` did not finish within the shutdown timeout. */
export class ShutdownTimeoutError extends Error {
  override readonly name = 'ShutdownTimeoutError';

  constructor(readonly timeout: number) {
    super(`Application did not shut down within ${timeout}ms.`);
  }
}

/** `start()` was called on an application that cannot start. */
export class ApplicationStateError extends Error {
  override readonly name = 'ApplicationStateError';
}

/**
 * A running unit of providers with a lifecycle. Create one with
 * `createApplication()` or `bootstrapApplication()`; inject it with
 * `inject(Application)`.
 */
export abstract class Application implements AsyncDisposable {
  static readonly providedIn: ProvidedIn = null;

  /** The application's root injector. */
  abstract readonly injector: Injector;
  abstract readonly state: ApplicationState;

  /**
   * Validates every registered config section, then runs start hooks in
   * order. If either fails, the application shuts down
   * (shutdown hooks, then the injector) and `start()` rejects with that error.
   * Calling it again returns the same promise.
   */
  abstract start(): Promise<void>;

  /**
   * Stops being ready, waits for the shutdown delay if it was running, runs
   * shutdown hooks in reverse order, then destroys the injector. If
   * called during startup, remaining start hooks are skipped and shutdown
   * begins once the current one finishes. Calling it again returns the same
   * promise.
   */
  abstract stop(): Promise<void>;

  abstract [Symbol.asyncDispose](): Promise<void>;
}

/** Creates an application without starting it. */
export function createApplication(
  options: ApplicationOptions = {},
): Application {
  return new StandardApplication(options);
}

const DEFAULT_SHUTDOWN_TIMEOUT = 10_000;

class StandardApplication extends Application {
  readonly injector: Injector;

  private currentState: ApplicationState = 'created';
  private stopRequested = false;
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;
  /** Whether any start hook has begun, so shutdown hooks should run. */
  private hooksStarted = false;
  private shutdownTimeout: number;
  private shutdownDelay: number;
  /** Set once the configuration is valid, so logging is configured. */
  private log?: Logger;

  constructor(options: ApplicationOptions) {
    super();
    this.shutdownTimeout = options.shutdownTimeout ?? DEFAULT_SHUTDOWN_TIMEOUT;
    this.shutdownDelay = options.shutdownDelay ?? 0;
    this.injector = Injector.create({
      name: options.name ?? 'application',
      providers: [
        provideConfig(ApplicationConfig, LoggingConfig),
        ...(options.providers ?? []),
        provide(Application, { useValue: this }),
      ],
    });
  }

  get state(): ApplicationState {
    return this.currentState;
  }

  override start(): Promise<void> {
    this.startPromise ??= this.runStart();
    return this.startPromise;
  }

  override stop(): Promise<void> {
    if (this.stopPromise === undefined) {
      if (this.currentState === 'starting') {
        // Let the current start hook finish; runStart then skips the rest.
        this.stopRequested = true;
        this.stopPromise = (this.startPromise ?? Promise.resolve())
          .catch(() => undefined)
          .then(() => this.shutDown('stopped'));
      } else {
        this.stopPromise = this.shutDown('stopped');
      }
    }

    return this.stopPromise;
  }

  override [Symbol.asyncDispose](): Promise<void> {
    return this.stop();
  }

  private async runStart(): Promise<void> {
    if (this.currentState !== 'created') {
      throw new ApplicationStateError(
        `Cannot start an application that is ${this.currentState}.`,
      );
    }

    this.currentState = 'starting';

    const startedAt = performance.now();

    try {
      this.loadConfiguration();
      this.log?.info('Starting', {
        profiles: this.injector.get(ConfigService).profiles,
      });
      this.hooksStarted = true;

      for (const hook of this.hooks(START_HOOKS)) {
        if (this.stopRequested) {
          break;
        }
        await runInInjectionContext(this.injector, hook);
      }

      if (this.stopRequested) {
        throw new ApplicationStateError(
          'Application was stopped during startup.',
        );
      }
    } catch (startError) {
      if (!this.stopRequested) {
        // stop() was not called, so clean up here.
        this.stopPromise = this.shutDown('failed');
        try {
          await this.stopPromise;
        } catch (cleanupError) {
          // eslint-disable-next-line preserve-caught-error -- both errors are kept in `errors`.
          throw new AggregateError(
            [startError, cleanupError],
            'Application failed to start and did not shut down cleanly.',
          );
        }
      }
      throw startError;
    }

    this.currentState = 'running';
    this.log?.info('Started', { durationMs: elapsed(startedAt) });
  }

  /** Validates all config sections and applies the `application` section. */
  private loadConfiguration(): void {
    this.injector
      .get(ConfigService)
      .validate(this.injector.get(CONFIG_SECTIONS, { optional: true }) ?? []);

    const settings = this.injector.get(ApplicationConfig);
    this.shutdownTimeout = settings.shutdownTimeout ?? this.shutdownTimeout;
    this.shutdownDelay = settings.shutdownDelay ?? this.shutdownDelay;
    this.log = this.injector.get(Logger).child('application');
  }

  private async shutDown(finalState: 'stopped' | 'failed'): Promise<void> {
    const wasRunning = this.currentState === 'running';
    const started = this.hooksStarted;
    const stoppingAt = performance.now();
    this.currentState = 'stopping';
    this.log?.info(
      'Stopping',
      wasRunning ? { delayMs: this.shutdownDelay } : {},
    );
    const work = async (): Promise<void> => {
      const errors: unknown[] = [];

      if (started) {
        for (const hook of this.hooks(SHUTDOWN_HOOKS).reverse()) {
          try {
            await runInInjectionContext(this.injector, hook);
          } catch (error) {
            errors.push(error);
          }
        }
      }

      try {
        await this.injector.destroy();
      } catch (error) {
        errors.push(
          ...(error instanceof AggregateError ? error.errors : [error]),
        );
      }

      if (errors.length === 1) {
        throw errors[0];
      }
      if (errors.length > 1) {
        throw new AggregateError(
          errors,
          `${errors.length} errors while stopping the application.`,
        );
      }
    };

    try {
      if (wasRunning && this.shutdownDelay > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.shutdownDelay));
      }
      await withTimeout(
        work(),
        this.shutdownTimeout,
        () => new ShutdownTimeoutError(this.shutdownTimeout),
      );
      this.log?.info('Stopped', { durationMs: elapsed(stoppingAt) });
    } finally {
      this.currentState = finalState;
    }
  }

  private hooks(token: typeof START_HOOKS): LifecycleHook[] {
    return [...(this.injector.get(token, { optional: true }) ?? [])];
  }
}

function elapsed(since: number): number {
  return Math.round(performance.now() - since);
}
