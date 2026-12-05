import {
  Application,
  type ApplicationState,
} from '../application/application.js';
import { inject, runInInjectionContext } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { withTimeout } from '../util/timeout.js';

/**
 * Checks one aspect of health. It passes unless it returns `false`, throws,
 * rejects, or times out. It runs in the application's injection context, so
 * it can call `inject()` before its first `await`.
 */
export type HealthCheckFn = () => unknown;

export interface HealthCheckOptions {
  /** Milliseconds before the check counts as failed. Defaults to 1000. */
  timeout?: number;
  /**
   * Milliseconds to reuse a result (passed or failed) for, so frequent
   * probes from several sources do not each hit a dependency. Defaults to 0.
   * Probes arriving while the check runs always share that run.
   */
  cache?: number;
}

export interface HealthCheck {
  readonly name: string;
  readonly check: HealthCheckFn;
  readonly timeout: number;
  /** Milliseconds to reuse a result for; 0 or undefined runs it every time. */
  readonly cache?: number;
}

export const READINESS_CHECKS = new InjectionToken<HealthCheck[]>(
  'READINESS_CHECKS',
);
export const LIVENESS_CHECKS = new InjectionToken<HealthCheck[]>(
  'LIVENESS_CHECKS',
);

const DEFAULT_CHECK_TIMEOUT = 1000;

/**
 * Adds a check that must pass for the application to receive traffic, such
 * as a database ping. A failing readiness check takes the instance out of
 * load balancing without restarting it.
 *
 * ```ts
 * readinessCheck('database', () => inject(Database).ping())
 * ```
 */
export function readinessCheck(
  name: string,
  check: HealthCheckFn,
  options: HealthCheckOptions = {},
): Provider {
  return provide(READINESS_CHECKS, {
    useValue: healthCheck(name, check, options),
    multi: true,
  });
}

/**
 * Adds a check that must pass for the process to be considered alive. A
 * failing liveness check gets the instance restarted, so only check for
 * states the process cannot recover from on its own, such as a deadlock.
 * Do not check external dependencies here; use `readinessCheck` for those.
 */
export function livenessCheck(
  name: string,
  check: HealthCheckFn,
  options: HealthCheckOptions = {},
): Provider {
  return provide(LIVENESS_CHECKS, {
    useValue: healthCheck(name, check, options),
    multi: true,
  });
}

function healthCheck(
  name: string,
  check: HealthCheckFn,
  options: HealthCheckOptions,
): HealthCheck {
  const cache = options.cache ?? 0;
  if (!(cache >= 0)) {
    throw new Error(
      `Health check "${name}" needs a cache of 0 or more milliseconds.`,
    );
  }
  return {
    name,
    check,
    timeout: options.timeout ?? DEFAULT_CHECK_TIMEOUT,
    cache,
  };
}

export type HealthStatus = 'up' | 'down';

export interface HealthCheckResult {
  status: HealthStatus;
  durationMs: number;
  error?: string;
  /** Set when the result was reused from an earlier run (see `cache`). */
  cached?: true;
}

export interface HealthReport {
  status: HealthStatus;
  state: ApplicationState;
  checks: Record<string, HealthCheckResult>;
}

/**
 * Reports readiness and liveness from the application state and the
 * registered checks.
 *
 * - Ready: the application is `running` and every readiness check passes.
 *   It stops being ready as soon as shutdown begins.
 * - Alive: the application has not `stopped` or `failed`, and every liveness
 *   check passes. It stays alive while starting and stopping, so a slow
 *   startup or graceful shutdown is not interrupted.
 *
 * Checks are skipped when the state alone decides the result.
 */
export class HealthService {
  private readonly app = inject(Application);
  private readonly readinessChecks = uniqueChecks(
    inject(READINESS_CHECKS, { optional: true }),
    'readiness',
  );
  private readonly livenessChecks = uniqueChecks(
    inject(LIVENESS_CHECKS, { optional: true }),
    'liveness',
  );
  /** Runs in progress, shared by concurrent probes. */
  private readonly running = new Map<HealthCheck, Promise<HealthCheckResult>>();
  /** Recent results of checks with a cache, and when they finished. */
  private readonly recent = new Map<
    HealthCheck,
    { result: HealthCheckResult; at: number }
  >();

  readiness(): Promise<HealthReport> {
    return this.report(this.app.state === 'running', this.readinessChecks);
  }

  liveness(): Promise<HealthReport> {
    const { state } = this.app;
    return this.report(
      state !== 'stopped' && state !== 'failed',
      this.livenessChecks,
    );
  }

  private async report(
    stateOk: boolean,
    checks: readonly HealthCheck[],
  ): Promise<HealthReport> {
    const { state } = this.app;

    if (!stateOk) {
      return { status: 'down', state, checks: {} };
    }

    const results = await Promise.all(
      checks.map((check) => this.result(check)),
    );
    const report: HealthReport = { status: 'up', state, checks: {} };

    checks.forEach((check, index) => {
      const result = results[index] as HealthCheckResult;
      report.checks[check.name] = result;
      if (result.status === 'down') {
        report.status = 'down';
      }
    });

    return report;
  }

  /** A cached result, the run in progress, or a new run. */
  private result(check: HealthCheck): Promise<HealthCheckResult> {
    const recent = this.recent.get(check);
    if (
      recent !== undefined &&
      performance.now() - recent.at < (check.cache ?? 0)
    ) {
      return Promise.resolve({ ...recent.result, cached: true });
    }
    let running = this.running.get(check);
    if (running === undefined) {
      running = this.run(check).then((result) => {
        this.running.delete(check);
        if ((check.cache ?? 0) > 0) {
          this.recent.set(check, { result, at: performance.now() });
        }
        return result;
      });
      this.running.set(check, running);
    }
    return running;
  }

  private async run(check: HealthCheck): Promise<HealthCheckResult> {
    const started = performance.now();
    const durationMs = (): number =>
      Math.round((performance.now() - started) * 100) / 100;

    try {
      const result = await withTimeout(
        Promise.resolve().then(() =>
          runInInjectionContext(this.app.injector, check.check),
        ),
        check.timeout,
        () => new Error(`Timed out after ${check.timeout}ms.`),
      );

      return result === false
        ? {
            status: 'down',
            durationMs: durationMs(),
            error: 'Check returned false.',
          }
        : { status: 'up', durationMs: durationMs() };
    } catch (error) {
      return {
        status: 'down',
        durationMs: durationMs(),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

function uniqueChecks(
  checks: readonly HealthCheck[] | null,
  kind: string,
): readonly HealthCheck[] {
  const seen = new Set<string>();

  for (const { name } of checks ?? []) {
    if (seen.has(name)) {
      throw new Error(`Duplicate ${kind} check name "${name}".`);
    }
    seen.add(name);
  }

  return checks ?? [];
}
