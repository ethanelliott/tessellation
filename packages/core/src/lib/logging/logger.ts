import { inject } from '../di/inject.js';
import { InjectionToken } from '../di/token.js';
import {
  formatJson,
  formatPretty,
  type LogFields,
  type LogRecord,
} from './format.js';
import { currentLogFields } from './log-context.js';
import { DEFAULT_REDACTED_KEYS, normalizeKey, redactFields } from './redact.js';
import {
  type LoggingSettings,
  LoggingConfig,
  type LogLevel,
  type LogThreshold,
} from './logging-config.js';

/** Receives every log record that passes the level threshold. */
export interface LogSink {
  write(record: LogRecord): void;
}

/**
 * Where log records go. The default writes to stdout in the format chosen by
 * `logging.format`. Provide your own to send logs elsewhere or to capture
 * them in tests:
 *
 * ```ts
 * provide(LOG_SINK, { useValue: { write: (record) => records.push(record) } })
 * ```
 */
export const LOG_SINK = new InjectionToken<LogSink>('LOG_SINK', {
  factory: () => {
    const format = settingsOrDefaults().format ?? 'auto';
    const stream = process.stdout;
    const pretty = format === 'pretty' || (format === 'auto' && stream.isTTY);
    const colors = pretty && stream.isTTY && stream.hasColors();

    // console.log rather than stream.write, so test runners can attribute
    // and silence log output.
    return {
      write: (record) => {
        console.log(
          pretty ? formatPretty(record, { colors }) : formatJson(record),
        );
      },
    };
  },
});

const SEVERITY: Record<LogThreshold, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: Number.POSITIVE_INFINITY,
};

interface LoggerState {
  readonly sink: LogSink;
  readonly settings: LoggingSettings;
  readonly name: string;
  readonly bindings: LogFields;
  readonly threshold: number;
  /** Normalized field names to redact; undefined when redaction is off. */
  readonly redact: ReadonlySet<string> | undefined;
}

/**
 * Structured logging. Inject it, give it a name for the part of the
 * application doing the logging, and pass data as fields rather than
 * building it into the message:
 *
 * ```ts
 * class Database {
 *   private readonly log = inject(Logger).child('database');
 *
 *   async connect() {
 *     this.log.info('Connected', { host, poolSize });
 *   }
 * }
 * ```
 *
 * Levels come from the `logging` config section, per logger name. Pass an
 * `Error` as the fields to log it under `err`.
 */
export class Logger {
  private readonly state: LoggerState;

  // `init` is internal, used by child(). The default value keeps the
  // constructor's arity at 0, which root-provided classes require.
  constructor(init: LoggerState | undefined = undefined) {
    this.state = init ?? rootState();
  }

  /** Dotted name, such as `database.pool`; empty for the root logger. */
  get name(): string {
    return this.state.name;
  }

  /**
   * A logger whose records carry `bindings`. With a name, the child's name is
   * appended to this logger's name and its level is looked up for the result.
   */
  child(name: string, bindings?: LogFields): Logger;
  child(bindings: LogFields): Logger;
  child(nameOrBindings: string | LogFields, bindings: LogFields = {}): Logger {
    const { state } = this;
    let name = state.name;
    let extra = bindings;

    if (typeof nameOrBindings === 'string') {
      if (!/^[\w-]+(\.[\w-]+)*$/.test(nameOrBindings)) {
        throw new Error(
          `Invalid logger name "${nameOrBindings}". Use letters, digits, "_" and "-", separated by dots.`,
        );
      }
      name = name === '' ? nameOrBindings : `${name}.${nameOrBindings}`;
    } else {
      extra = nameOrBindings;
    }

    return new Logger({
      ...state,
      name,
      bindings: { ...state.bindings, ...extra },
      threshold: thresholdFor(name, state.settings),
    });
  }

  /** Whether records at `level` are written. */
  isEnabled(level: LogLevel): boolean {
    return SEVERITY[level] >= this.state.threshold;
  }

  trace(message: string, fields?: LogFields | Error): void {
    this.log('trace', message, fields);
  }

  debug(message: string, fields?: LogFields | Error): void {
    this.log('debug', message, fields);
  }

  info(message: string, fields?: LogFields | Error): void {
    this.log('info', message, fields);
  }

  warn(message: string, fields?: LogFields | Error): void {
    this.log('warn', message, fields);
  }

  error(message: string, fields?: LogFields | Error): void {
    this.log('error', message, fields);
  }

  fatal(message: string, fields?: LogFields | Error): void {
    this.log('fatal', message, fields);
  }

  log(level: LogLevel, message: string, fields?: LogFields | Error): void {
    if (!this.isEnabled(level)) {
      return;
    }

    const { state } = this;
    const context = currentLogFields();
    const base =
      context === undefined
        ? state.bindings
        : { ...context, ...state.bindings };
    const all =
      fields === undefined
        ? base
        : {
            ...base,
            ...(fields instanceof Error ? { err: fields } : fields),
          };
    state.sink.write({
      time: new Date(),
      level,
      logger: state.name,
      message,
      fields:
        state.redact === undefined ? all : redactFields(all, state.redact),
    });
  }
}

function rootState(): LoggerState {
  const settings = settingsOrDefaults();
  return {
    sink: inject(LOG_SINK),
    settings,
    name: '',
    bindings: {},
    threshold: thresholdFor('', settings),
    redact:
      settings.redact?.enabled === false
        ? undefined
        : new Set(
            [...DEFAULT_REDACTED_KEYS, ...(settings.redact?.keys ?? [])].map(
              normalizeKey,
            ),
          ),
  };
}

/** The logging settings, or defaults when the section is not registered. */
function settingsOrDefaults(): LoggingSettings {
  return inject(LoggingConfig, { optional: true }) ?? {};
}

/** The level of the most specific configured name that covers `name`. */
function thresholdFor(name: string, settings: LoggingSettings): number {
  const levels = settings.levels ?? {};
  const segments = name === '' ? [] : name.split('.');

  for (let length = segments.length; length > 0; length -= 1) {
    const level = levels[segments.slice(0, length).join('.')];
    if (level !== undefined) {
      return SEVERITY[level];
    }
  }

  return SEVERITY[settings.level ?? 'info'];
}
