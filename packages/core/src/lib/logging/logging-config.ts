import { defineConfig } from '../config/config-section.js';
import {
  boolean,
  list,
  nested,
  oneOf,
  record,
  type Settings,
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
  /**
   * The shape of `json` lines: `pino` writes what pino writes (numeric
   * levels, epoch-millisecond times, `pid`, `hostname`, the logger under
   * `name`); `classic` writes ISO times, level names and `logger`.
   */
  json: oneOf(['pino', 'classic']).default('pino'),
  redact: nested({
    /** Redact sensitive fields such as `authorization` and `password`, and passwords in URLs such as `postgres://user:pass@host`. */
    enabled: boolean().default(true),
    /** More field names to redact, compared without case, `-` or `_`. */
    keys: list(string(/^[\w-]+$/, 'a field name')).default([]),
  }).default({}),
};

/** Settings under the `logging` config section. */
export type LoggingSettings = Settings<typeof loggingShape>;

/** The `logging` config section, registered by every application. */
export const LoggingConfig = defineConfig('logging', loggingShape);
