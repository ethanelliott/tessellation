import { defineConfig } from '../config/config-section.js';
import {
  boolean,
  list,
  nested,
  oneOf,
  record,
  type Settings,
  settingsSchema,
  string,
} from '../config/settings-schema.js';

export const LOG_LEVELS = [
  'trace',
  'debug',
  'info',
  'warn',
  'error',
  'fatal',
] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

/** A level, or `silent` to log nothing. */
export type LogThreshold = LogLevel | 'silent';

const threshold = oneOf<LogThreshold>([...LOG_LEVELS, 'silent']);

const loggingShape = {
  /** Minimum level for all loggers. Defaults to `info`. */
  level: threshold,
  /** Minimum level per logger name, including its children. */
  levels: record(threshold),
  /** `json`, `pretty`, or `auto` (the default): `pretty` on a terminal. */
  format: oneOf(['auto', 'json', 'pretty']),
  redact: nested({
    /** Redact sensitive fields such as `authorization` and `password`. Defaults to true. */
    enabled: boolean(),
    /** More field names to redact, compared without case, `-` or `_`. */
    keys: list(string(/^[\w-]+$/, 'a field name')),
  }),
  /** Also send log records to an OpenTelemetry collector over OTLP/HTTP. */
  otlp: nested({
    /** Such as http://otel-collector:4318/v1/logs. Export is off when unset or empty. */
    url: string(/^(https?:\/\/\S+)?$/, 'an http(s) URL'),
    headers: record(string()),
    /** Minimum level exported, above `level`. Defaults to every record logged. */
    level: oneOf(LOG_LEVELS),
    /** `service.name` of exported records. Defaults to `app`. */
    serviceName: string(/\S/, 'a service name'),
  }),
};

/** Settings under the `logging` config section. */
export type LoggingSettings = Settings<typeof loggingShape>;

/** The `logging` config section, registered by every application. */
export const LoggingConfig = defineConfig(
  'logging',
  settingsSchema(loggingShape),
);
