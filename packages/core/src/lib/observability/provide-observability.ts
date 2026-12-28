import type { ConfigValues } from '../config/config-section.js';
import type { Provider } from '../di/provider.js';
import {
  type HealthConfig,
  provideHealthServer,
} from '../health/health-server.js';
import {
  type MetricsConfig,
  provideMetrics,
} from '../metrics/provide-metrics.js';
import {
  provideTracing,
  type TracingOptions,
} from '../tracing/provide-tracing.js';

/** Defaults for each part of `provideObservability()`, which config files override. */
export interface ObservabilityOptions {
  /** Settings for `provideHealthServer()`. */
  health?: ConfigValues<typeof HealthConfig>;
  /** Settings for `provideMetrics()`. */
  metrics?: ConfigValues<typeof MetricsConfig>;
  /** Options for `provideTracing()`. */
  tracing?: TracingOptions;
}

/**
 * What every service in production needs to be looked after: health probes,
 * metrics and tracing. It is `provideHealthServer()`, `provideMetrics()` and
 * `provideTracing()` in one; list those you want instead to leave one out.
 *
 * ```ts
 * defineApplication({
 *   name: 'notes',
 *   providers: [provideObservability(), provideRoutes(noteRoutes), provideHttp()],
 * });
 * ```
 */
export function provideObservability({
  health,
  metrics,
  tracing,
}: ObservabilityOptions = {}): Provider[] {
  return [
    ...provideHealthServer(health),
    ...provideMetrics(metrics),
    ...provideTracing(tracing),
  ];
}
