import { ApplicationConfig } from '../application/application-config.js';
import { CONFIG_LAYERS } from '../config/config-options.js';
import { defineConfig } from '../config/config-section.js';
import {
  duration,
  field,
  nested,
  oneOf,
  type Settings,
  string,
} from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { LOG_LEVELS } from '../logging/logging-config.js';

const url = string(/^(https?:\/\/\S+)?$/, 'an http(s) URL');

const keyValues = field<
  Record<string, string>,
  Readonly<Record<string, string>> | string
>((value, path, issues) => {
  if (value === undefined || value === '') {
    return undefined;
  }
  const pairs = typeof value === 'string' ? parsePairs(value) : value;
  if (typeof pairs !== 'object' || pairs === null || Array.isArray(pairs)) {
    issues.push({ message: KEY_VALUES_EXPECTED, path });
    return undefined;
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(pairs)) {
    if (typeof entry !== 'string') {
      issues.push({ message: KEY_VALUES_EXPECTED, path: [...path, key] });
      return undefined;
    }
    result[key] = entry;
  }
  return result;
});

const KEY_VALUES_EXPECTED =
  'Expected a mapping of strings, or "key=value,key=value".';

function parsePairs(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const pair of text.split(',')) {
    const separator = pair.indexOf('=');
    if (separator > 0) {
      const key = pair.slice(0, separator).trim();
      result[key] = decodeURIComponent(pair.slice(separator + 1).trim());
    }
  }
  return result;
}

const TEMPORALITIES = oneOf(['cumulative', 'delta', 'lowmemory']);

const temporality = field<'cumulative' | 'delta' | 'lowmemory'>(
  (value, path, issues) =>
    TEMPORALITIES(
      typeof value === 'string' ? value.toLowerCase() : value,
      path,
      issues,
    ),
);

const signalFields = {
  /** `otlp` exports the signal; `none` does not. */
  exporter: oneOf(['otlp', 'none']).default('otlp'),
  /** The signal's full URL. Defaults to `endpoint` with `/v1/<signal>`. */
  endpoint: url,
};

const otelShape = {
  /** Base URL of an OTLP/HTTP collector, such as http://otel-collector:4318. */
  endpoint: url,
  /** Headers sent with every export, such as an API key. */
  headers: keyValues.default({}),
  /** Resource attributes added to everything exported, beside `service.name`. */
  resource: keyValues.default({}),
  logs: nested({
    ...signalFields,
    /** Minimum level exported, above `logging.level`. */
    level: oneOf(LOG_LEVELS).default('trace'),
  }).default({}),
  metrics: nested({
    ...signalFields,
    /** How often to push metrics. */
    interval: duration().default('30s'),
    /** `cumulative` sends the totals since the start, `delta` what was added since the last export, and `lowmemory` deltas except for counters read from elsewhere. */
    temporality: temporality.default('cumulative'),
  }).default({}),
  traces: nested(signalFields).default({}),
};

/** Settings under the `otel` config section. */
export type OtelSettings = Settings<typeof otelShape>;

/**
 * The `otel` config section, registered by every application: where logs,
 * metrics and traces are exported over OTLP/HTTP. Nothing is exported until
 * `endpoint` or a signal's `endpoint` is set. The standard `OTEL_*`
 * environment variables give its defaults; config files override them.
 */
export const OtelConfig = defineConfig('otel', otelShape);

export type OtelSignal = 'logs' | 'metrics' | 'traces';

export interface OtlpTargetSettings {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly resource: Readonly<Record<string, string>>;
}

export function otlpTarget(
  signalName: OtelSignal,
): OtlpTargetSettings | undefined {
  const otel = inject(OtelConfig, { optional: true });
  if (otel === undefined || otel[signalName].exporter === 'none') {
    return undefined;
  }
  const target = signalUrl(otel, signalName);
  if (target === undefined) {
    return undefined;
  }
  const name = inject(ApplicationConfig, { optional: true })?.name ?? 'app';
  return {
    url: target,
    headers: otel.headers,
    resource: { ...otel.resource, 'service.name': name },
  };
}

function signalUrl(
  otel: OtelSettings,
  signalName: OtelSignal,
): string | undefined {
  const own = otel[signalName].endpoint;
  if (own !== undefined && own !== '') {
    return own;
  }
  if (otel.endpoint === undefined || otel.endpoint === '') {
    return undefined;
  }
  return `${otel.endpoint.replace(/\/+$/, '')}/v1/${signalName}`;
}

const ENVIRONMENT_DEFAULTS = {
  endpoint: '${env:OTEL_EXPORTER_OTLP_ENDPOINT:-}',
  headers: '${env:OTEL_EXPORTER_OTLP_HEADERS:-}',
  resource: '${env:OTEL_RESOURCE_ATTRIBUTES:-}',
  logs: {
    exporter: '${env:OTEL_LOGS_EXPORTER:-otlp}',
    endpoint: '${env:OTEL_EXPORTER_OTLP_LOGS_ENDPOINT:-}',
  },
  metrics: {
    exporter: '${env:OTEL_METRICS_EXPORTER:-otlp}',
    endpoint: '${env:OTEL_EXPORTER_OTLP_METRICS_ENDPOINT:-}',
    interval: '${env:OTEL_METRIC_EXPORT_INTERVAL:-30s}',
    temporality:
      '${env:OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE:-cumulative}',
  },
  traces: {
    exporter: '${env:OTEL_TRACES_EXPORTER:-otlp}',
    endpoint: '${env:OTEL_EXPORTER_OTLP_TRACES_ENDPOINT:-}',
  },
};

export function otelEnvironmentDefaults(): Provider {
  return provide(CONFIG_LAYERS, {
    useValue: { key: 'otel', values: ENVIRONMENT_DEFAULTS },
    multi: true,
  });
}
