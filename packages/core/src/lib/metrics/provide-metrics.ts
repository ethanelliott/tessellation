import { onStart, type StopHook } from '../application/hooks.js';
import {
  type ConfigValues,
  defineConfig,
  provideConfig,
} from '../config/config-section.js';
import {
  boolean,
  record,
  type Settings,
  string,
} from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { HEALTH_SERVER_ROUTES, HealthConfig } from '../health/health-server.js';
import { Logger } from '../logging/logger.js';
import { OtelConfig, otlpTarget } from '../otlp/otel-config.js';
import { supervisedProcess } from '../processes/supervised-process.js';
import { OtlpMetricExporter } from './otlp-metric-exporter.js';
import { registerProcessMetrics } from './process-metrics.js';
import { MetricsRegistry } from './registry.js';

const metricsShape = {
  /** Path on the health server. */
  path: string(/^\/\S*$/, 'a path starting with "/"').default('/metrics'),
  /** Collect CPU, memory, file descriptor, heap, garbage collection and event loop metrics. */
  processMetrics: boolean().default(true),
  /** Labels added to every series, such as service or region. */
  defaultLabels: record(string()).default({}),
};

/** Settings under the `metrics` config section. */
export type MetricsSettings = Settings<typeof metricsShape>;

/** The `metrics` config section, registered by `provideMetrics()`. */
export const MetricsConfig = defineConfig('metrics', metricsShape, {
  registeredBy: 'provideMetrics()',
});

/**
 * Serves the {@link MetricsRegistry} in the Prometheus format on the health
 * server, and pushes it over OTLP when the `otel` section sets an endpoint.
 * `settings` are defaults that the `metrics` config section overrides.
 */
export function provideMetrics(
  settings?: ConfigValues<typeof MetricsConfig>,
): Provider[] {
  return [
    provideConfig(MetricsConfig, settings),
    provide(HEALTH_SERVER_ROUTES, {
      useFactory: () => {
        const registry = inject(MetricsRegistry);
        const log = inject(Logger).child('metrics');
        return {
          path: inject(MetricsConfig).path,
          handle: async () => ({
            status: 200,
            contentType: 'text/plain; version=0.0.4; charset=utf-8',
            body: await registry.render((metric, error) =>
              log.warn('Could not collect a metric', { metric, err: error }),
            ),
          }),
        };
      },
      multi: true,
    }),
    onStart(startMetrics),
  ];
}

function startMetrics(): StopHook {
  const { defaultLabels, processMetrics } = inject(MetricsConfig);
  const registry = inject(MetricsRegistry);
  const number = supervisedProcess()?.number;
  registry.setDefaultLabels(
    number === undefined
      ? defaultLabels
      : { ...defaultLabels, process: String(number) },
  );
  const stopProcessMetrics = processMetrics
    ? registerProcessMetrics(registry)
    : undefined;
  const exporter = inject(OTLP_METRIC_EXPORTER);
  exporter?.start();
  if (
    exporter === null &&
    inject(HealthConfig, { optional: true }) === undefined
  ) {
    inject(Logger)
      .child('metrics')
      .warn(
        'Metrics are collected but not served: add provideHealthServer() to expose /metrics.',
      );
  }
  return async () => {
    await exporter?.stop();
    stopProcessMetrics?.();
  };
}

const OTLP_METRIC_EXPORTER = new InjectionToken<OtlpMetricExporter | null>(
  'OTLP_METRIC_EXPORTER',
  {
    factory: () => {
      const target = otlpTarget('metrics');
      if (target === undefined) {
        return null;
      }
      const { interval, temporality } = inject(OtelConfig).metrics;
      return new OtlpMetricExporter(
        inject(MetricsRegistry),
        { ...target, interval, temporality },
        inject(Logger).child('metrics'),
      );
    },
  },
);
