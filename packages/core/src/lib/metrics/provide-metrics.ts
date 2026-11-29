import { onStart } from '../application/hooks.js';
import { defineConfig, provideConfig } from '../config/config-section.js';
import {
  boolean,
  record,
  type Settings,
  settingsSchema,
  string,
} from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { DestroyRef } from '../di/injector.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { HEALTH_SERVER_ROUTES, HealthServer } from '../health/health-server.js';
import { Logger } from '../logging/logger.js';
import { registerProcessMetrics } from './process-metrics.js';
import { MetricsRegistry } from './registry.js';

const metricsShape = {
  /** Path on the health server. Defaults to /metrics. */
  path: string(/^\/\S*$/, 'a path starting with "/"'),
  /** Collect CPU, memory, heap and event loop metrics. Defaults to true. */
  processMetrics: boolean(),
  /** Labels added to every series, such as service or region. */
  defaultLabels: record(string()),
};

/** Settings under the `metrics` config section. */
export type MetricsSettings = Settings<typeof metricsShape>;

/** The `metrics` config section, registered by `provideMetrics()`. */
export const MetricsConfig = defineConfig(
  'metrics',
  settingsSchema(metricsShape),
);

/**
 * The metrics registry, when metrics are enabled with `provideMetrics()`.
 * Modules inject it optionally to record metrics only when someone collects
 * them (the HTTP layer does this for request metrics).
 */
export const METRICS = new InjectionToken<MetricsRegistry>('METRICS');

const METRICS_OPTIONS = new InjectionToken<MetricsSettings>('METRICS_OPTIONS', {
  factory: () => ({}),
});

/**
 * Collects metrics and serves them in the Prometheus format on the health
 * server (`/metrics` by default). Settings in the `metrics` config section
 * override `options`.
 */
export function provideMetrics(options: MetricsSettings = {}): Provider[] {
  return [
    provide(METRICS_OPTIONS, { useValue: options }),
    provideConfig(MetricsConfig),
    provide(METRICS, {
      useFactory: () => {
        const settings = metricsSettings();
        const registry = inject(MetricsRegistry);
        registry.setDefaultLabels(settings.defaultLabels ?? {});
        if (settings.processMetrics !== false) {
          inject(DestroyRef).onDestroy(registerProcessMetrics(registry));
        }
        return registry;
      },
    }),
    provide(HEALTH_SERVER_ROUTES, {
      useFactory: () => {
        const registry = inject(METRICS);
        return {
          path: metricsSettings().path ?? '/metrics',
          handle: async () => ({
            status: 200,
            contentType: 'text/plain; version=0.0.4; charset=utf-8',
            body: await registry.render(),
          }),
        };
      },
      multi: true,
    }),
    onStart(() => {
      inject(METRICS);
      if (inject(HealthServer, { optional: true }) === null) {
        inject(Logger)
          .child('metrics')
          .warn(
            'Metrics are collected but not served: add provideHealthServer() to expose /metrics.',
          );
      }
    }),
  ];
}

function metricsSettings(): MetricsSettings {
  return {
    ...inject(METRICS_OPTIONS),
    ...inject(MetricsConfig, { optional: true }),
  };
}
