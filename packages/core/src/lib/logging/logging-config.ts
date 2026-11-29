import { defineConfig } from '../config/config-section.js';
import {
  oneOf,
  record,
  type Settings,
  settingsSchema,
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
  /**
   * Minimum level per logger name. A name also applies to its children, so
   * `database` covers `database.pool`. The most specific name wins.
   */
  levels: record(threshold),
  /**
   * `json` (one object per line), `pretty` (readable, colored on a terminal),
   * or `auto` (the default): `pretty` when stdout is a terminal, else `json`.
   */
  format: oneOf(['auto', 'json', 'pretty']),
};

/** Settings under the `logging` config section. */
export type LoggingSettings = Settings<typeof loggingShape>;

/**
 * The `logging` config section, registered by every application.
 *
 * ```yaml
 * logging:
 *   level: info
 *   format: json
 *   levels:
 *     database: debug
 * ```
 */
export const LoggingConfig = defineConfig(
  'logging',
  settingsSchema(loggingShape),
);
