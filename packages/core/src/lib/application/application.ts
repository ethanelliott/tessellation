import { runInInjectionContext } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import type { ProvidedIn } from '../di/token.js';
import { withTimeout } from '../util/timeout.js';
import { type LifecycleHook, SHUTDOWN_HOOKS, START_HOOKS } from './hooks.js';

/**
 * - `created`: constructed, not started.
 * - `starting`: start hooks are running.
 * - `running`: every start hook finished. The application is ready.
 * - `stopping`: shutdown hooks and cleanup are running.
 * - `stopped`: shut down after `stop()`.
 * - `failed`: a start hook threw; the application has been shut down.
 */
export type ApplicationState =
  'created' | 'starting' | 'running' | 'stopping' | 'stopped' | 'failed';

export interface ApplicationOptions {
  /** Providers for the application's root injector. */
  providers?: readonly Provider[];
  /** Used for the root injector and in error messages. */
  name?: string;
  /**
   * Maximum time `stop()` may take, in milliseconds, before it rejects with
   * a `ShutdownTimeoutError`. Defaults to 10 seconds; `Infinity` disables it.
   */
  shutdownTimeout?: number;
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
   * Runs start hooks in order. If one throws, the application shuts down
   * (shutdown hooks, then the injector) and `start()` rejects with that error.
   * Calling it again returns the same promise.
   */
  abstract start(): Promise<void>;

  /**
   * Runs shutdown hooks in reverse order, then destroys the injector. If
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
  private readonly shutdownTimeout: number;

  constructor(options: ApplicationOptions) {
    super();
    this.shutdownTimeout = options.shutdownTimeout ?? DEFAULT_SHUTDOWN_TIMEOUT;
    this.injector = Injector.create({
      name: options.name ?? 'application',
      providers: [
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

    try {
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
          throw new AggregateError(
            [startError, cleanupError],
            'Application failed to start and did not shut down cleanly.',
          );
        }
      }
      throw startError;
    }

    this.currentState = 'running';
  }

  private async shutDown(finalState: 'stopped' | 'failed'): Promise<void> {
    const started = this.currentState !== 'created';
    this.currentState = 'stopping';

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
      await withTimeout(
        work(),
        this.shutdownTimeout,
        () => new ShutdownTimeoutError(this.shutdownTimeout),
      );
    } finally {
      this.currentState = finalState;
    }
  }

  private hooks(token: typeof START_HOOKS): LifecycleHook[] {
    return [...(this.injector.get(token, { optional: true }) ?? [])];
  }
}
