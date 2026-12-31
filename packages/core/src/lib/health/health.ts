import {
  Application,
  type ApplicationState,
} from '../application/application.js';
import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { inject, runInInjectionContext } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { withTimeout } from '../util/timeout.js';

/** Passes unless it returns `false`, throws or times out. Runs in an injection context. */
export type HealthCheckFn = () => unknown;

export interface HealthCheckOptions {
  /** How long before the check counts as failed. Defaults to 1s. */
  timeout?: Duration;
  /** How long to reuse a result for. Defaults to 0. */
  cache?: Duration;
}

export interface HealthCheck {
  readonly name: string;
  readonly check: HealthCheckFn;
  readonly timeout: number;
  /** Milliseconds to reuse a result for; 0 or undefined runs it every time. */
  readonly cache?: number;
}

/** The checks that `/readyz` runs, which `readinessCheck()` adds to. */
export const READINESS_CHECKS = new InjectionToken<HealthCheck[]>(
  'READINESS_CHECKS',
);
/** The checks that `/livez` runs, which `livenessCheck()` adds to. */
export const LIVENESS_CHECKS = new InjectionToken<HealthCheck[]>(
  'LIVENESS_CHECKS',
);

const DEFAULT_CHECK_TIMEOUT = 1000;

/**
 * Adds a check that must pass to receive traffic, such as a database ping.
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
 * Adds a check that must pass for the process to be alive. A failure restarts
 * the instance, so do not check external dependencies here.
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
  return {
    name,
    check,
    timeout: toMilliseconds(
      options.timeout ?? DEFAULT_CHECK_TIMEOUT,
      `health check "${name}" timeout`,
    ),
    cache: toMilliseconds(options.cache ?? 0, `health check "${name}" cache`),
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
 * Ready: `running` and every readiness check passes. Alive: not `stopped` or
 * `failed`, and every liveness check passes.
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
  private readonly running = new Map<HealthCheck, Promise<HealthCheckResult>>();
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
      const result = results[index];
      report.checks[check.name] = result;
      if (result.status === 'down') {
        report.status = 'down';
      }
    });

    return report;
  }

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
  checks: readonly HealthCheck[] | undefined,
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
