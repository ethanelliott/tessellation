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
  /** Minimum level for all loggers. */
  level: threshold.default('info'),
  /** Minimum level per logger name, including its children. */
  levels: record(threshold).default({}),
  /** `json`, `pretty`, or `auto`: `pretty` on a terminal. */
  format: oneOf(['auto', 'json', 'pretty']).default('auto'),
  redact: nested({
    /** Redact sensitive fields such as `authorization` and `password`. */
    enabled: boolean().default(true),
    /** More field names to redact, compared without case, `-` or `_`. */
    keys: list(string(/^[\w-]+$/, 'a field name')).default([]),
  }).default({}),
  /** Also send log records to an OpenTelemetry collector over OTLP/HTTP. */
  otlp: nested({
    /** Such as http://otel-collector:4318/v1/logs. Export is off when unset or empty. */
    url: string(/^(https?:\/\/\S+)?$/, 'an http(s) URL'),
    headers: record(string()).default({}),
    /** Minimum level exported, above `level`. */
    level: oneOf(LOG_LEVELS).default('trace'),
    /** `service.name` of exported records. */
    serviceName: string(/\S/, 'a service name').default('app'),
  }).default({}),
};

/** Settings under the `logging` config section. */
export type LoggingSettings = Settings<typeof loggingShape>;

/** The `logging` config section, registered by every application. */
export const LoggingConfig = defineConfig(
  'logging',
  settingsSchema(loggingShape),
);
