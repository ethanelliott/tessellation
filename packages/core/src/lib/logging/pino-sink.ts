import { escapeReserved, type LogFields } from './format.js';
import type { LogSink } from './logger.js';
import type { LogLevel } from './logging-config.js';

type PinoLogFn = (fields: LogFields, message: string) => void;

/** The parts of a pino logger that `pinoSink()` calls. A pino `Logger` has them. */
export type PinoLike = Readonly<Record<LogLevel, PinoLogFn>> & {
  child: (bindings: LogFields) => PinoLike;
};

/** Options for `pinoSink()`. */
export interface PinoSinkOptions {
  /**
   * The binding that carries the tessellation logger's name, such as
   * `database.pool`. Defaults to `name`; choose another, such as `module`,
   * when the pino logger already binds `name` itself.
   */
  readonly nameKey?: string;
}

const PINO_KEYS = ['level', 'time', 'pid', 'hostname', 'msg'];

/**
 * A log sink that hands each record to an existing pino logger, so it goes
 * through that logger's level, hooks, serializers, redaction and transport
 * along with the rest of the application's logs. Each tessellation logger
 * becomes a pino child bound to its name.
 *
 * ```ts
 * provide(LOG_SINK, { useValue: pinoSink(pino()) })
 * ```
 */
export function pinoSink(
  logger: PinoLike,
  options: PinoSinkOptions = {},
): LogSink {
  const nameKey = options.nameKey ?? 'name';
  const reserved = new Set([...PINO_KEYS, nameKey]);
  const children = new Map<string, PinoLike>([['', logger]]);
  const childFor = (name: string): PinoLike => {
    let child = children.get(name);
    if (child === undefined) {
      child = logger.child({ [nameKey]: name });
      children.set(name, child);
    }
    return child;
  };
  return {
    write: (record) => {
      childFor(record.logger)[record.level](
        escapeReserved(record.fields, reserved),
        record.message,
      );
    },
  };
}
