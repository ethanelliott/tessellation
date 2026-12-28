import {
  type ConfigValues,
  defineConfig,
  provideConfig,
} from '../config/config-section.js';
import {
  field,
  list,
  type Settings,
  string,
} from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { Logger } from '../logging/logger.js';
import { otlpTarget } from '../otlp/otel-config.js';
import { OtlpExporter } from './otlp-exporter.js';
import { SPAN_EXPORTERS, type SpanExporter, TRACING } from './tracing.js';

const sampleRate = field<number>((value, path, issues) => {
  if (value === undefined) {
    return undefined;
  }
  const number =
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number === 'number' && number >= 0 && number <= 1) {
    return number;
  }
  issues.push({ message: 'Expected a number from 0 to 1.', path });
  return undefined;
});

const tracingShape = {
  /** Fraction of new traces that are recorded, from 0 to 1. */
  sampleRate: sampleRate.default(1),
  /** Paths whose requests are not traced, such as `/wp-login.php`. One that ends in `/*` stands for all that is below it. */
  ignore: list(
    string(/^\/(?:[^*]*|(?:[^*]*\/)?\*)$/, 'a path such as /up or /up/*'),
  ).default([]),
  /** Clients whose requests are not traced, by a part of their `User-Agent` in any case, such as `kube-probe`. */
  ignoreUserAgents: list(
    string(/\S/, 'a part of a user agent, such as kube-probe'),
  ).default([]),
};

/** Settings under the `tracing` config section. */
export type TracingSettings = Settings<typeof tracingShape>;

/** The `tracing` config section, registered by `provideTracing()`. */
export const TracingConfig = defineConfig('tracing', tracingShape, {
  registeredBy: 'provideTracing()',
});

/**
 * Turns tracing on, exporting spans to `exporters`, and over OTLP when the
 * `otel` section sets an endpoint. Other options are defaults that the
 * `tracing` config section overrides.
 *
 * ```ts
 * provideTracing({ sampleRate: 0.1 })
 * ```
 */
export function provideTracing(
  options: ConfigValues<typeof TracingConfig> & {
    exporters?: SpanExporter[];
  } = {},
): Provider[] {
  const { exporters, ...settings } = options;
  return [
    provideConfig(TracingConfig, settings),
    provide(TRACING, {
      useFactory: () => ({ sampleRate: inject(TracingConfig).sampleRate }),
    }),
    ...(exporters ?? []).map((exporter) =>
      provide(SPAN_EXPORTERS, { useValue: exporter, multi: true }),
    ),
    provide(SPAN_EXPORTERS, {
      multi: true,
      useFactory: (): SpanExporter => {
        const target = otlpTarget('traces');
        if (target === undefined) {
          return { export: () => undefined };
        }
        return new OtlpExporter({
          ...target,
          logger: inject(Logger).child('tracing'),
        });
      },
    }),
  ];
}

/** An exporter that logs each finished span at debug level, for development. */
export function logSpanExporter(): SpanExporter {
  const log = inject(Logger).child('tracing');
  return {
    export: (span) =>
      log.debug('Span', {
        name: span.name,
        kind: span.kind,
        durationMs: Math.round((span.endTime - span.startTime) * 100) / 100,
        status: span.status,
        ...span.attributes,
      }),
  };
}
