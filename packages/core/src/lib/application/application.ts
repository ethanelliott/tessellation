import { setImmediate as nextTurn } from 'node:timers/promises';

import { CONFIG_SECTIONS, provideConfig } from '../config/config-section.js';
import { ConfigService } from '../config/config-service.js';
import { type InjectOptions, runInInjectionContext } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import type { ProviderToken } from '../di/token.js';
import { Logger } from '../logging/logger.js';
import { LoggingConfig } from '../logging/logging-config.js';
import { OtelConfig, otelEnvironmentDefaults } from '../otlp/otel-config.js';
import { TopicBroker, TopicsConfig } from '../topics/topic-backend.js';
import { withTimeout } from '../util/timeout.js';
import { ApplicationConfig } from './application-config.js';
import { startHooks, type StopHook } from './hooks.js';

/** `failed`: invalid configuration or a start hook threw; it has been shut down. */
export type ApplicationState =
  'created' | 'starting' | 'running' | 'stopping' | 'stopped' | 'failed';

export interface ApplicationOptions {
  /** Providers for the application's root injector. */
  providers?: readonly Provider[];
  /**
   * The service's name, the default for `application.name`. The
   * `OTEL_SERVICE_NAME` environment variable and config files override it.
   */
  name?: string;
}

/** An application described by `defineApplication()`: values, with nothing started. */
export interface ApplicationDefinition extends ApplicationOptions {
  readonly providers: readonly Provider[];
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

/** A set of providers with a lifecycle. Inject it with `inject(Application)`. */
export abstract class Application implements AsyncDisposable {
  /** The application's root injector. */
  abstract readonly injector: Injector;
  abstract readonly state: ApplicationState;

  /**
   * Validates config sections, then runs start hooks in order. On failure it
   * shuts down and rejects. Idempotent.
   */
  abstract start(): Promise<void>;

  /**
   * Stops being ready, waits out the shutdown delay, runs the stop hooks that
   * start hooks returned in reverse order, then destroys the injector, which
   * disposes what it created. Idempotent.
   */
  abstract stop(): Promise<void>;

  abstract [Symbol.asyncDispose](): Promise<void>;

  /** Resolves a token from the root injector: `app.get(HttpServer)`. */
  get<T>(
    token: ProviderToken<T>,
    options: InjectOptions & { optional: true },
  ): T | undefined;
  get<T>(token: ProviderToken<T>, options?: InjectOptions): T;
  get<T>(token: ProviderToken<T>, options?: InjectOptions): T | undefined {
    return this.injector.get(token, options);
  }
}

/**
 * Describes an application once, for `bootstrapApplication()` to run and for
 * `createTestApplication()` to test. Nothing starts here.
 *
 * ```ts
 * // src/app.ts
 * export const app = defineApplication({
 *   name: 'notes',
 *   providers: [provideDatabase(), provideRoutes(noteRoutes), provideHttp()],
 * });
 *
 * // src/main.ts
 * await bootstrapApplication(app);
 * ```
 */
export function defineApplication(
  application: ApplicationOptions,
): ApplicationDefinition {
  return { ...application, providers: application.providers ?? [] };
}

/** Creates an application without starting it. */
export function createApplication(
  options: ApplicationOptions = {},
): Application {
  return new StandardApplication(options);
}

class StandardApplication extends Application {
  readonly injector: Injector;

  private currentState: ApplicationState = 'created';
  private readonly stopping = new AbortController();
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;
  private readonly stopHooks: StopHook[] = [];
  private shutdownTimeout = Infinity;
  private shutdownDelay = 0;
  private log?: Logger;

  constructor(options: ApplicationOptions) {
    super();
    const name = options.name ?? 'app';
    this.injector = Injector.create({
      name,
      providers: [
        provideConfig(ApplicationConfig, {
          name: `\${env:OTEL_SERVICE_NAME:-${name}}`,
        }),
        provideConfig(LoggingConfig),
        provideConfig(OtelConfig),
        provideConfig(TopicsConfig),
        otelEnvironmentDefaults(),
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
        this.stopping.abort(
          new ApplicationStateError('Application was stopped during startup.'),
        );
        this.stopPromise = Promise.allSettled([this.startPromise]).then(() =>
          this.shutDown('stopped'),
        );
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
      await this.runStartHooks(this.stopping.signal);
    } catch (startError) {
      const { signal } = this.stopping;
      if (isAbortOf(startError, signal)) {
        signal.throwIfAborted();
      }
      if (!signal.aborted) {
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

  private async runStartHooks(signal: AbortSignal): Promise<void> {
    for (const hook of startHooks(this.injector)) {
      signal.throwIfAborted();
      const stop = await runInInjectionContext(this.injector, () =>
        hook({ signal }),
      );
      if (typeof stop === 'function') {
        this.stopHooks.push(stop);
      }
    }
    signal.throwIfAborted();
  }

  private loadConfiguration(): void {
    this.injector
      .get(ConfigService)
      .validate(this.injector.get(CONFIG_SECTIONS, { optional: true }) ?? []);

    const settings = this.injector.get(ApplicationConfig);
    this.shutdownTimeout =
      settings.shutdownTimeout === 0 ? Infinity : settings.shutdownTimeout;
    this.shutdownDelay = settings.shutdownDelay;
    this.log = this.injector.get(Logger).child('application');
    this.injector.get(TopicBroker);
  }

  private async shutDown(finalState: 'stopped' | 'failed'): Promise<void> {
    const wasRunning = this.currentState === 'running';
    const stoppingAt = performance.now();
    this.currentState = 'stopping';
    this.log?.info(
      'Stopping',
      wasRunning ? { delayMs: this.shutdownDelay } : {},
    );
    try {
      if (wasRunning && this.shutdownDelay > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.shutdownDelay));
      }
      await withTimeout(
        this.runShutdown(),
        this.shutdownTimeout,
        () => new ShutdownTimeoutError(this.shutdownTimeout),
      );
      this.log?.info('Stopped', { durationMs: elapsed(stoppingAt) });
    } finally {
      this.currentState = finalState;
    }
  }

  private async runShutdown(): Promise<void> {
    const errors: unknown[] = [];

    for (
      let stop = this.stopHooks.pop();
      stop !== undefined;
      stop = this.stopHooks.pop()
    ) {
      try {
        await runInInjectionContext(this.injector, stop);
      } catch (error) {
        errors.push(error);
      }
    }

    await nextTurn();
    try {
      await this.injector.destroy();
    } catch (error) {
      const failures: unknown[] =
        error instanceof AggregateError ? error.errors : [error];
      errors.push(...failures);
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
  }
}

function isAbortOf(error: unknown, signal: AbortSignal): boolean {
  if (!signal.aborted || !(error instanceof Error)) {
    return false;
  }
  return (
    error === signal.reason ||
    error.name === 'AbortError' ||
    isAbortOf(error.cause, signal)
  );
}

function elapsed(since: number): number {
  return Math.round(performance.now() - since);
}
