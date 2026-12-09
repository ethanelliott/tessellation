import { pino } from 'pino';
import { describe, expect, it } from 'vitest';

import {
  Injector,
  LOG_SINK,
  Logger,
  type LogRecord,
  pinoSink,
  type PinoSinkOptions,
  provide,
} from '../../index.js';
import { formatJson } from '../../integration.js';

const TIME = new Date('2026-01-02T03:04:05.006Z');

function pinoLines(options: pino.LoggerOptions = {}): {
  logger: pino.Logger;
  lines: Record<string, unknown>[];
} {
  const lines: Record<string, unknown>[] = [];
  const logger = pino(
    {
      level: 'trace',
      timestamp: () => `,"time":${TIME.getTime()}`,
      ...options,
    },
    {
      write: (line: string) => {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  );
  return { logger, lines };
}

function through(target: pino.Logger, options?: PinoSinkOptions): Logger {
  return Injector.create({
    providers: [provide(LOG_SINK, { useValue: pinoSink(target, options) })],
  }).get(Logger);
}

describe('formatJson against pino', () => {
  it('writes the same line as pino for every level', () => {
    const { logger, lines } = pinoLines();
    const error = Object.assign(new TypeError('bad input'), { code: 'E_BAD' });

    for (const level of [
      'trace',
      'debug',
      'info',
      'warn',
      'error',
      'fatal',
    ] as const) {
      const record: LogRecord = {
        time: TIME,
        level,
        logger: 'database.pool',
        message: 'Connected',
        fields: { host: 'db', port: 5432, err: error },
      };
      const child = logger.child({ name: 'database.pool' });
      child[level]({ host: 'db', port: 5432, err: error }, 'Connected');
      const ours = JSON.parse(formatJson(record)) as Record<string, unknown>;
      const theirs = lines.at(-1) ?? {};

      expect(Object.keys(ours)).toEqual(Object.keys(theirs));
      expect(ours).toEqual(theirs);
    }
  });
});

describe('pinoSink', () => {
  it('hands records to pino, as children named after the logger', () => {
    const { logger, lines } = pinoLines();
    const log = through(logger);

    log.info('Started');
    log.child('database').warn('Slow query', { ms: 120, msg: 'shadowed' });
    log.child('database').error('Failed', new Error('refused'));

    expect(lines).toEqual([
      expect.objectContaining({ level: 30, msg: 'Started' }),
      expect.objectContaining({
        level: 40,
        name: 'database',
        ms: 120,
        _msg: 'shadowed',
        msg: 'Slow query',
      }),
      expect.objectContaining({
        level: 50,
        name: 'database',
        err: expect.objectContaining({ type: 'Error', message: 'refused' }),
        msg: 'Failed',
      }),
    ]);
    expect(lines[0]).not.toHaveProperty('name');
  });

  it('redacts before pino sees the record', () => {
    const { logger, lines } = pinoLines();

    through(logger).info('Connecting', {
      password: 'hunter2',
      url: 'postgres://app:secret@db/app',
    });

    expect(lines[0]).toMatchObject({
      password: '[Redacted]',
      url: 'postgres://app:[Redacted]@db/app',
    });
  });

  it('binds the logger name under another key when pino has its own name', () => {
    const { logger, lines } = pinoLines({ name: 'checkout' });

    through(logger, { nameKey: 'module' }).child('payments').info('Charged');

    expect(lines[0]).toMatchObject({ name: 'checkout', module: 'payments' });
  });

  it('keeps pino in charge of its own level', () => {
    const { logger, lines } = pinoLines({ level: 'warn' });

    const log = through(logger);
    log.info('Dropped by pino');
    log.warn('Kept');

    expect(lines.map((line) => line['msg'])).toEqual(['Kept']);
  });
});
