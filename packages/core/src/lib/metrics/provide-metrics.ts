import { onShutdown, onStart } from '../application/hooks.js';
import { defineConfig, provideConfig } from '../config/config-section.js';
import {
  boolean,
  duration,
  nested,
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
import { OtlpMetricExporter } from './otlp-metric-exporter.js';
import { registerProcessMetrics } from './process-metrics.js';
import { MetricsRegistry } from './registry.js';

const metricsShape = {
  /** Path on the health server. Defaults to /metrics. */
  path: string(/^\/\S*$/, 'a path starting with "/"'),
  /** Collect CPU, memory, heap and event loop metrics. Defaults to true. */
  processMetrics: boolean(),
  /** Labels added to every series, such as service or region. */
  defaultLabels: record(string()),
  /** Also push metrics to an OpenTelemetry collector over OTLP/HTTP. */
  otlp: nested({
    /** Such as http://otel-collector:4318/v1/metrics. Export is off when unset or empty. */
    url: string(/^(https?:\/\/\S+)?$/, 'an http(s) URL'),
    headers: record(string()),
    /** How often to push. Defaults to 30s. */
    interval: duration(),
    /** `service.name` of exported metrics. Defaults to `app`. */
    serviceName: string(/\S/, 'a service name'),
  }),
};

/** Settings under the `metrics` config section. */
export type MetricsSettings = Settings<typeof metricsShape>;

/** The `metrics` config section, registered by `provideMetrics()`. */
export const MetricsConfig = defineConfig(
  'metrics',
  settingsSchema(metricsShape),
);

/** The metrics registry, when `provideMetrics()` is used. Inject it optionally. */
export const METRICS = new InjectionToken<MetricsRegistry>('METRICS');

const METRICS_OPTIONS = new InjectionToken<MetricsSettings>('METRICS_OPTIONS', {
  factory: () => ({}),
});

/** Serves metrics in the Prometheus format on the health server, and pushes them over OTLP when `metrics.otlp.url` is set. */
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
      const exporter = inject(OTLP_METRIC_EXPORTER);
      exporter?.start();
      if (
        exporter === null &&
        inject(HealthServer, { optional: true }) === null
      ) {
        inject(Logger)
          .child('metrics')
          .warn(
            'Metrics are collected but not served: add provideHealthServer() to expose /metrics.',
          );
      }
    }),
    onShutdown(async () => inject(OTLP_METRIC_EXPORTER)?.stop()),
  ];
}

const OTLP_METRIC_EXPORTER = new InjectionToken<OtlpMetricExporter | null>(
  'OTLP_METRIC_EXPORTER',
  {
    factory: () => {
      const settings = metricsSettings().otlp;
      if (settings?.url === undefined || settings.url === '') {
        return null;
      }
      return new OtlpMetricExporter(
        inject(METRICS),
        { ...settings, url: settings.url },
        inject(Logger).child('metrics'),
      );
    },
  },
);

function metricsSettings(): MetricsSettings {
  return {
    ...inject(METRICS_OPTIONS),
    ...inject(MetricsConfig, { optional: true }),
  };
}
