import { defaultsOf } from '../config/config-section.js';
import { inject } from '../di/inject.js';
import { DestroyRef } from '../di/injector.js';
import { InjectionToken } from '../di/token.js';
import { OtelConfig, otlpTarget } from '../otlp/otel-config.js';
import { RECORDERS } from '../recording/recorder.js';
import {
  formatJson,
  formatPretty,
  type LogFields,
  type LogRecord,
} from './format.js';
import { currentLogFields } from './log-context.js';
import {
  LoggingConfig,
  type LoggingSettings,
  type LogLevel,
  type LogThreshold,
} from './logging-config.js';
import { otlpLogSink } from './otlp-log-sink.js';
import { redactedKeys, redactFields, scrubUrlCredentials } from './redact.js';
import { stdoutLines } from './stdout-lines.js';

/** Receives every log record that passes the level threshold. */
export interface LogSink {
  write: (record: LogRecord) => void;
}

/** Where log records go. Defaults to stdout, formatted per `logging.format`. */
export const LOG_SINK = new InjectionToken<LogSink>('LOG_SINK', {
  factory: () => {
    const { format, json } = loggingSettings();
    const stream = process.stdout;
    const pretty = format === 'pretty' || (format === 'auto' && stream.isTTY);
    const colors = pretty && stream.isTTY && stream.hasColors();

    if (pretty) {
      return {
        write: (record) => {
          stream.write(`${formatPretty(record, { colors })}\n`);
        },
      };
    }
    const lines = stdoutLines();
    return {
      write: (record) => {
        lines.write(formatJson(record, json));
        if (SEVERITY[record.level] >= SEVERITY.error) {
          lines.flush();
        }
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
 * Structured logging. Pass an `Error` as the fields to log it under `err`.
 *
 * ```ts
 * inject(Logger).child('database').info('Connected', { host });
 * ```
 */
export class Logger {
  private readonly state: LoggerState;

  // eslint-disable-next-line @typescript-eslint/no-useless-default-assignment -- keeps the constructor's length at 0, so the root injector creates a Logger itself.
  constructor(init: LoggerState | undefined = undefined) {
    this.state = init ?? rootState();
  }

  /** Dotted name, such as `database.pool`; empty for the root logger. */
  get name(): string {
    return this.state.name;
  }

  /** A logger named `<this>.<name>` whose records carry `bindings`. */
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
      bindings: { ...state.bindings, ...redacted(extra, state.redact) },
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
        : { ...redacted(context, state.redact), ...state.bindings };
    state.sink.write({
      time: new Date(),
      level,
      logger: state.name,
      message:
        state.redact === undefined ? message : scrubUrlCredentials(message),
      fields:
        fields === undefined
          ? base
          : { ...base, ...redacted(callFields(fields), state.redact) },
    });
  }
}

function callFields(fields: LogFields | Error): LogFields {
  return fields instanceof Error ? { err: fields } : fields;
}

function redacted(
  fields: LogFields,
  keys: ReadonlySet<string> | undefined,
): LogFields {
  return keys === undefined ? fields : redactFields(fields, keys);
}

function rootState(): LoggerState {
  const settings = loggingSettings();
  return {
    sink: withRecorders(withExport(inject(LOG_SINK))),
    settings,
    name: '',
    bindings: {},
    threshold: thresholdFor('', settings),
    redact: settings.redact.enabled
      ? redactedKeys(settings.redact.keys)
      : undefined,
  };
}

function withExport(sink: LogSink): LogSink {
  const target = otlpTarget('logs');
  const otel = inject(OtelConfig, { optional: true });
  if (target === undefined || otel === null) {
    return sink;
  }
  const exporting = otlpLogSink(sink, { ...target, level: otel.logs.level });
  inject(DestroyRef).onDestroy(exporting.close);
  return exporting;
}

function withRecorders(sink: LogSink): LogSink {
  const recorders = (inject(RECORDERS, { optional: true }) ?? []).filter(
    (recorder) => recorder !== undefined,
  );
  return recorders.length === 0
    ? sink
    : {
        write: (record) => {
          sink.write(record);
          for (const recorder of recorders) {
            recorder.log(record);
          }
        },
      };
}

function loggingSettings(): LoggingSettings {
  return inject(LoggingConfig, { optional: true }) ?? defaultsOf(LoggingConfig);
}

function thresholdFor(name: string, settings: LoggingSettings): number {
  const levels: Readonly<Record<string, LogThreshold | undefined>> =
    settings.levels;
  const segments = name === '' ? [] : name.split('.');

  for (let length = segments.length; length > 0; length -= 1) {
    const level = levels[segments.slice(0, length).join('.')];
    if (level !== undefined) {
      return SEVERITY[level];
    }
  }

  return SEVERITY[settings.level];
}
