import { defineConfig, provideConfig } from '../config/config-section.js';
import {
  nested,
  record,
  type Settings,
  settingsSchema,
  string,
} from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import type { FieldParser } from '../config/settings-schema.js';
import { Logger } from '../logging/logger.js';
import { OtlpExporter } from './otlp-exporter.js';
import { SPAN_EXPORTERS, type SpanExporter, TRACING } from './tracing.js';

const sampleRate: FieldParser<number> = (value, path, issues) => {
  // Number('') is 0: an empty placeholder must not silently turn sampling off.
  const number =
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number === 'number' && number >= 0 && number <= 1) {
    return number;
  }
  issues.push({ message: 'Expected a number from 0 to 1.', path });
  return undefined;
};

const tracingShape = {
  /** Fraction of new traces that are recorded, from 0 to 1. Defaults to 1. */
  sampleRate,
  /** `service.name` for exported spans. Defaults to `app`. */
  serviceName: string(/\S/, 'a service name'),
  /** Export spans to an OpenTelemetry collector over OTLP/HTTP. */
  otlp: nested({
    /** Such as http://otel-collector:4318/v1/traces. Export is off when unset or empty. */
    url: string(/^(https?:\/\/\S+)?$/, 'an http(s) URL'),
    headers: record(string()),
  }),
};

/** Settings under the `tracing` config section. */
export type TracingSettings = Settings<typeof tracingShape>;

/** The `tracing` config section, registered by `provideTracing()`. */
export const TracingConfig = defineConfig(
  'tracing',
  settingsSchema(tracingShape),
);

/**
 * Turns tracing on: HTTP requests, jobs and instrumented modules create
 * spans, continuing incoming `traceparent` headers, and logs carry trace and
 * span ids. Spans go to `exporters` and, when `tracing.otlp.url` is set, to
 * an OpenTelemetry collector.
 */
export function provideTracing(
  options: { exporters?: SpanExporter[] } = {},
): Provider[] {
  return [
    provideConfig(TracingConfig),
    provide(TRACING, {
      useFactory: () => ({ sampleRate: inject(TracingConfig).sampleRate ?? 1 }),
    }),
    ...(options.exporters ?? []).map((exporter) =>
      provide(SPAN_EXPORTERS, { useValue: exporter, multi: true }),
    ),
    provide(SPAN_EXPORTERS, {
      multi: true,
      useFactory: (): SpanExporter => {
        const settings = inject(TracingConfig);
        if (settings.otlp?.url === undefined || settings.otlp.url === '') {
          return { export: () => undefined };
        }
        // Created by a factory, so the injector flushes it on shutdown.
        return new OtlpExporter({
          url: settings.otlp.url,
          headers: settings.otlp.headers ?? {},
          serviceName: settings.serviceName ?? 'app',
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
