import { hostname } from 'node:os';

import { describe, expect, it, vi } from 'vitest';

import {
  addLogFields,
  ConfigError,
  createApplication,
  currentLogFields,
  inject,
  Injector,
  LOG_SINK,
  Logger,
  LoggingConfig,
  type LogRecord,
  provide,
  provideConfig,
  provideConfigValues,
  settings,
  withLogFields,
} from '../../index.js';
import { formatJson, formatPretty, REDACTED } from '../../integration.js';

function setup(logging?: Record<string, unknown>): {
  logger: Logger;
  records: LogRecord[];
} {
  const records: LogRecord[] = [];
  const injector = Injector.create({
    providers: [
      provideConfigValues(logging === undefined ? {} : { logging }),
      provideConfig(LoggingConfig),
      provide(LOG_SINK, {
        useValue: { write: (record) => records.push(record) },
      }),
    ],
  });
  return { logger: injector.get(Logger), records };
}

const record = (overrides: Partial<LogRecord> = {}): LogRecord => ({
  time: new Date('2026-01-02T03:04:05.006Z'),
  level: 'info',
  logger: 'database',
  message: 'Connected',
  fields: {},
  ...overrides,
});

describe('Logger', () => {
  it('is provided in root and works without configuration', () => {
    const write = vi.fn();
    const injector = Injector.create({
      providers: [provide(LOG_SINK, { useValue: { write } })],
    });

    injector.get(Logger).info('hello');

    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'info', message: 'hello', logger: '' }),
    );
  });

  it('writes records with fields', () => {
    const { logger, records } = setup();

    logger.warn('Slow query', { durationMs: 1200 });

    expect(records).toEqual([
      {
        time: expect.any(Date),
        level: 'warn',
        logger: '',
        message: 'Slow query',
        fields: { durationMs: 1200 },
      },
    ]);
  });

  it('logs an Error passed as fields under err', () => {
    const { logger, records } = setup();
    const error = new Error('boom');

    logger.error('Failed', error);

    expect(records[0]?.fields).toEqual({ err: error });
  });

  it('defaults to info level', () => {
    const { logger, records } = setup();

    logger.debug('hidden');
    logger.info('shown');

    expect(records.map((r) => r.message)).toEqual(['shown']);
    expect(logger.isEnabled('debug')).toBe(false);
    expect(logger.isEnabled('info')).toBe(true);
  });

  it('names children and merges bindings', () => {
    const { logger, records } = setup();
    const child = logger.child('database', { pool: 'main' });
    const grandchild = child.child('pool').child({ connection: 3 });

    grandchild.info('Acquired', { pool: 'override' });

    expect(grandchild.name).toBe('database.pool');
    expect(records[0]).toMatchObject({
      logger: 'database.pool',
      fields: { pool: 'override', connection: 3 },
    });
  });

  it('rejects invalid names', () => {
    const { logger } = setup();

    expect(() => logger.child('bad name')).toThrow('Invalid logger name');
    expect(() => logger.child('a..b')).toThrow('Invalid logger name');
  });

  it('uses the most specific configured level for a name', () => {
    const { logger, records } = setup({
      level: 'warn',
      levels: { database: 'debug', 'database.pool': 'error', http: 'silent' },
    });

    logger.info('root info');
    logger.warn('root warn');
    logger.child('database').debug('db debug');
    logger.child('database').child('query').debug('query debug');
    logger.child('database').child('pool').warn('pool warn');
    logger.child('database').child('pool').error('pool error');
    logger.child('http').fatal('http fatal');
    logger.child('databases').info('not a child of database');

    expect(records.map((r) => r.message)).toEqual([
      'root warn',
      'db debug',
      'query debug',
      'pool error',
    ]);
  });

  it('adds fields from the log context, across awaits', async () => {
    const { logger, records } = setup();
    const child = logger.child('jobs', { worker: 1 });

    await withLogFields({ requestId: 'r1', worker: 0 }, async () => {
      await Promise.resolve();
      child.info('inside', { step: 2 });
      withLogFields({ step: 1 }, () => child.info('nested'));
    });
    child.info('outside');

    expect(records.map((r) => r.fields)).toEqual([
      { requestId: 'r1', worker: 1, step: 2 },
      { requestId: 'r1', worker: 1, step: 1 },
      { worker: 1 },
    ]);
    expect(currentLogFields()).toBeUndefined();
  });

  it('adds fields to the current scope for later records', async () => {
    const { logger, records } = setup();

    expect(addLogFields({ ignored: true })).toBe(false);
    await withLogFields({ requestId: 'r1' }, async () => {
      withLogFields({}, () => addLogFields({ inner: true }));
      await Promise.resolve();
      addLogFields({ user: 'ada' });
      logger.info('after');
    });

    expect(records[0]?.fields).toEqual({ requestId: 'r1', user: 'ada' });
  });

  it('can be injected and named in a service', () => {
    const { records } = setup();
    class Database {
      readonly log = inject(Logger).child('database');
    }
    const injector = Injector.create({
      providers: [
        provide(LOG_SINK, {
          useValue: { write: (r) => records.push(r) },
        }),
      ],
    });

    injector.get(Database).log.info('Connected');

    expect(records[0]?.logger).toBe('database');
  });

  it('rejects invalid logging configuration', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({
          logging: { level: 'loud', format: 'xml', levels: { db: 'nope' } },
        }),
      ],
    });

    const error = (await app
      .start()
      .catch((caughtError: unknown) => caughtError)) as ConfigError;

    expect(error).toBeInstanceOf(ConfigError);
    expect(error.issues.map((i) => `${i.path}: ${i.message}`)).toEqual([
      'logging.level: Expected one of: trace, debug, info, warn, error, fatal, silent.',
      'logging.format: Expected one of: auto, json, pretty.',
      'logging.levels.db: Expected one of: trace, debug, info, warn, error, fatal, silent.',
    ]);
  });

  describe('default sink', () => {
    async function logWith(
      format: string,
      json = 'pino',
      log: (logger: Logger) => void = (logger) => {
        logger.info('hello', { a: 1 });
      },
    ): Promise<string[]> {
      const write = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      try {
        log(
          Injector.create({
            providers: [
              provideConfigValues({ logging: { format, json } }),
              provideConfig(LoggingConfig),
            ],
          }).get(Logger),
        );
        await new Promise(setImmediate);
        return write.mock.calls.map(([chunk]) => String(chunk));
      } finally {
        write.mockRestore();
      }
    }

    it('writes JSON lines in the shape pino writes', async () => {
      const [chunk] = await logWith('json');

      expect(JSON.parse(chunk)).toMatchObject({
        level: 30,
        pid: process.pid,
        msg: 'hello',
        a: 1,
      });
    });

    it('writes classic JSON lines when asked', async () => {
      const [chunk] = await logWith('json', 'classic');

      expect(JSON.parse(chunk)).toMatchObject({
        level: 'info',
        msg: 'hello',
        a: 1,
      });
    });

    it('batches JSON lines into one write per tick', async () => {
      const chunks = await logWith('json', 'pino', (logger) => {
        logger.info('one');
        logger.info('two');
      });

      expect(chunks).toHaveLength(1);
      expect(
        chunks[0]
          ?.trimEnd()
          .split('\n')
          .map((line) => (JSON.parse(line) as { msg: string }).msg),
      ).toEqual(['one', 'two']);
    });

    it('writes errors at once, with the lines before them', async () => {
      const write = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      try {
        const logger = Injector.create({
          providers: [
            provideConfigValues({ logging: { format: 'json' } }),
            provideConfig(LoggingConfig),
          ],
        }).get(Logger);
        logger.info('before');
        logger.error('failed');

        expect(write).toHaveBeenCalledOnce();
        expect(String(write.mock.calls[0]?.[0]).split('\n')).toHaveLength(3);
      } finally {
        write.mockRestore();
      }
    });

    it('writes pretty lines', async () => {
      expect(await logWith('pretty')).toEqual([
        expect.stringMatching(/^\d\d:\d\d:\d\d\.\d{3} INFO {2}hello a=1\n$/),
      ]);
    });

    it('uses JSON when stdout is not a terminal', async () => {
      expect(process.stdout.isTTY).toBeFalsy();
      const [chunk] = await logWith('auto');

      expect(() => JSON.parse(chunk) as unknown).not.toThrow();
    });
  });
});

describe('redaction', () => {
  it('replaces sensitive values at any depth, without changing the input', () => {
    const { logger, records } = setup();
    const headers = { Authorization: 'Bearer abc', accept: 'json' };
    const request = { headers, body: { user: 'ada', Password: 'hunter2' } };

    logger.child({ apiKey: 'k-123' }).info('Calling', {
      request,
      attempts: [{ 'x-api-key': 'k-456', ok: true }],
      token: '',
      count: 3,
    });

    expect(records[0]?.fields).toEqual({
      apiKey: REDACTED,
      request: {
        headers: { Authorization: REDACTED, accept: 'json' },
        body: { user: 'ada', Password: REDACTED },
      },
      attempts: [{ 'x-api-key': REDACTED, ok: true }],
      token: '',
      count: 3,
    });
    expect(headers.Authorization).toBe('Bearer abc');
  });

  it('redacts log context fields and configured keys', async () => {
    const { logger, records } = setup({ redact: { keys: ['ssn'] } });

    await withLogFields({ session_id: 's-1' }, () => {
      logger.info('Saved', { SSN: '123-45-6789', name: 'Ada' });
      return Promise.resolve();
    });

    expect(records[0]?.fields).toEqual({
      session_id: REDACTED,
      SSN: REDACTED,
      name: 'Ada',
    });
  });

  it('keeps objects without sensitive keys as they are', () => {
    const { logger, records } = setup();
    const user = { id: 1, roles: ['admin'] };

    logger.info('Loaded', { user });

    expect(records[0]?.fields['user']).toBe(user);
  });

  it('redacts credentials, connection strings and JWTs by default', () => {
    const { logger, records } = setup();

    logger.info('Connecting', {
      databaseUrl: 'postgres://app:pw@db/app',
      DSN: 'https://key@sentry.example.com/1',
      jwt: 'eyJ.a.b',
      credentials: { user: 'ada' },
    });

    expect(records[0]?.fields).toEqual({
      databaseUrl: REDACTED,
      DSN: REDACTED,
      jwt: REDACTED,
      credentials: REDACTED,
    });
  });

  it('redacts JWTs, in messages and values of any name', () => {
    const { logger, records } = setup();
    const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2ln-bmF0_dXJl';

    logger.warn(`Refused Bearer ${token}.`, {
      sent: token,
      url: `https://example.com/?t=Bearer%20${token}&page=2`,
      plain: 'eyJ is how the header starts',
    });

    expect(records[0]?.message).toBe(`Refused Bearer ${REDACTED}.`);
    expect(records[0]?.fields).toEqual({
      sent: REDACTED,
      url: `https://example.com/?t=Bearer%20${REDACTED}&page=2`,
      plain: 'eyJ is how the header starts',
    });
  });

  it('redacts passwords in URLs, in messages and values', () => {
    const { logger, records } = setup();

    logger.warn('Retrying postgres://app:s3cret@db:5432/app', {
      target: 'redis://:hunter2@cache:6379/0',
      nested: { urls: ['amqp://guest:guest@mq', 'https://example.com/a@b'] },
      plain: 'https://ada@example.com',
    });

    expect(records[0]?.message).toBe(
      `Retrying postgres://app:${REDACTED}@db:5432/app`,
    );
    expect(records[0]?.fields).toEqual({
      target: `redis://:${REDACTED}@cache:6379/0`,
      nested: {
        urls: [`amqp://guest:${REDACTED}@mq`, 'https://example.com/a@b'],
      },
      plain: 'https://ada@example.com',
    });
  });

  it.each(['hun@ter2', '@hun@@ter2', 'hun/ter2', 'hun?t#er2'])(
    'redacts all of the password %s in a URL',
    (password) => {
      const { logger, records } = setup();
      logger.info(`postgres://app:${password}@db:5432/app`, {
        text: `{"url":"redis://:${password}@cache:6379","to":"a@b.co"}`,
      });
      expect(records[0]?.message).toBe(
        `postgres://app:${REDACTED}@db:5432/app`,
      );
      expect(records[0]?.fields).toEqual({
        text: `{"url":"redis://:${REDACTED}@cache:6379","to":"a@b.co"}`,
      });
    },
  );

  it('keeps an @ in the path of a URL without a password', () => {
    const { logger, records } = setup();
    const urls = [
      'http://localhost:3000/users/bob@example.com',
      'http://[::1]:3000/users/bob@example.com',
      'https://example.com/a:b/@scope/name',
    ].join(' ');
    logger.info(urls);
    expect(records[0]?.message).toBe(urls);
  });

  it('redacts at any depth, in class instances and in circular values', () => {
    class Login {
      readonly user = 'ada';
      readonly password = 'hunter2';

      get label(): string {
        return `login of ${this.user}`;
      }
    }
    const { logger, records } = setup();
    let deep: object = { password: 'hunter2' };
    for (let depth = 0; depth < 20; depth += 1) {
      deep = depth % 2 === 0 ? [deep] : { deep };
    }
    const circular: Record<string, unknown> = { password: 'hunter2' };
    circular['self'] = circular;
    const login = new Login();
    const at = new Date(0);
    const bytes = new Uint8Array(2);

    logger.info('Values', {
      deep,
      circular,
      login,
      again: login,
      url: new URL('postgres://app:hunter2@db/app'),
      json: { toJSON: () => ({ token: 'hunter2', ok: true }) },
      at,
      bytes,
    });

    const [logged] = records;
    expect(formatJson(logged)).not.toContain('hunter2');
    expect(formatPretty(logged)).not.toContain('hunter2');
    expect(logged.fields).toMatchObject({
      circular: { password: REDACTED, self: '[Circular]' },
      login: { user: 'ada', password: REDACTED, label: 'login of ada' },
      again: { password: REDACTED },
      url: `postgres://app:${REDACTED}@db/app`,
      json: { token: REDACTED, ok: true },
    });
    expect(logged.fields['login']).toBeInstanceOf(Login);
    expect(logged.fields['at']).toBe(at);
    expect(logged.fields['bytes']).toBe(bytes);
    expect(login.password).toBe('hunter2');
  });

  it('redacts what toJSON() gives when that has a toJSON() of its own', () => {
    class Inner {
      readonly #name = 'ada';
      readonly token = 'hunter2';

      toJSON(): object {
        return { name: this.#name, token: this.token };
      }
    }
    const { logger, records } = setup();

    logger.info('Value', { outer: { toJSON: () => new Inner() } });

    expect(formatJson(records[0])).toContain(`"outer":{"token":"${REDACTED}"}`);
  });

  it('cuts off values nested too deep to walk, and keeps logging', () => {
    const { logger, records } = setup();
    const depth = 20_000;
    const deep: unknown = JSON.parse(
      `${'{"a":'.repeat(depth)}{"password":"hunter2"}${'}'.repeat(depth)}`,
    );
    const broken = {
      toJSON: () => {
        throw new Error('no JSON');
      },
    };

    logger.info('Deep', { deep });
    logger.info('Broken', { broken });

    expect(formatJson(records[0])).toContain('"[Too deep]"');
    expect(formatJson(records[0])).not.toContain('hunter2');
    expect(formatJson(records[1])).toContain('"message":"no JSON"');
  });

  it('prints secrets from config as redacted', () => {
    const { logger, records } = setup();
    const password = new settings.Secret('hunter2');

    logger.info('Config', { db: { pass: password } });

    expect(formatJson(records[0] ?? record())).toContain(
      '"db":{"pass":"[Redacted]"}',
    );
    expect(String(password)).toBe(REDACTED);
    expect(password.reveal()).toBe('hunter2');
  });

  it('redacts errors, with their stack, cause and properties, without changing them', () => {
    const { logger, records } = setup();
    const url = 'postgres://app:hunter2@db/app';
    const cause = Object.assign(new Error('refused'), { password: 'hunter2' });
    const error = new RangeError(`Could not connect to ${url}`, { cause });

    logger.error('Failed', error);
    logger.error('Failed', {
      err: new AggregateError([new Error(url)], 'Several'),
    });

    const logged = records[0]?.fields['err'];
    expect(logged).toBeInstanceOf(RangeError);
    expect(records.map((record) => formatJson(record)).join('')).not.toContain(
      'hunter2',
    );
    expect(formatPretty(records[0])).not.toContain('hunter2');
    expect(formatJson(records[0])).toContain(
      'postgres://app:[Redacted]@db/app',
    );
    expect(error.message).toContain('hunter2');
    expect(cause.password).toBe('hunter2');
  });

  it('keeps errors without anything to redact as they are', () => {
    const { logger, records } = setup();
    const error = new Error('plain', { cause: new Error('cause') });

    logger.error('Failed', error);

    expect(records[0]?.fields['err']).toBe(error);
  });

  it('looks for passwords in long text in linear time', () => {
    const { logger, records } = setup();
    const text = `${'a.'.repeat(150_000)}://`;

    logger.info('Rejected', { text, url: '1-redis://:hunter2@cache' });

    expect(records[0]?.fields).toEqual({
      text,
      url: `1-redis://:${REDACTED}@cache`,
    });
  });

  it('can be turned off', () => {
    const { logger, records } = setup({ redact: { enabled: false } });

    logger.info('Debugging', { password: 'visible' });

    expect(records[0]?.fields).toEqual({ password: 'visible' });
  });
});

describe('formatJson', () => {
  it('writes the line pino writes', () => {
    expect(formatJson(record({ fields: { host: 'db' } }))).toBe(
      `{"level":30,"time":1767323045006,"pid":${process.pid},"hostname":${JSON.stringify(hostname())},"name":"database","host":"db","msg":"Connected"}`,
    );
  });

  it('omits the logger name for the root logger', () => {
    expect(JSON.parse(formatJson(record({ logger: '' })))).not.toHaveProperty(
      'name',
    );
  });

  it('prefixes fields that use reserved names', () => {
    expect(
      JSON.parse(
        formatJson(
          record({ fields: { level: 'x', msg: 'y', name: 'z', pid: 0 } }),
        ),
      ),
    ).toMatchObject({
      level: 30,
      msg: 'Connected',
      name: 'database',
      pid: process.pid,
      _level: 'x',
      _msg: 'y',
      _name: 'z',
      _pid: 0,
    });
  });

  it('writes the classic shape when asked', () => {
    expect(formatJson(record({ fields: { host: 'db' } }), 'classic')).toBe(
      '{"time":"2026-01-02T03:04:05.006Z","level":"info","logger":"database","msg":"Connected","host":"db"}',
    );
    expect(
      JSON.parse(
        formatJson(record({ fields: { level: 'x', logger: 'y' } }), 'classic'),
      ),
    ).toMatchObject({ level: 'info', _level: 'x', _logger: 'y' });
  });

  it('expands errors with their cause and properties', () => {
    const cause = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    const error = new Error('Could not connect', { cause });

    const json = JSON.parse(formatJson(record({ fields: { err: error } }))) as {
      err: Record<string, unknown> & { cause: Record<string, unknown> };
    };

    expect(json.err).toMatchObject({
      type: 'Error',
      message: 'Could not connect',
      stack: expect.stringContaining('Could not connect'),
    });
    expect(json.err.cause).toMatchObject({
      type: 'Error',
      message: 'refused',
      code: 'ECONNREFUSED',
    });
  });

  it('handles bigints, circular references and shared references', () => {
    const shared = { id: 1 };
    const circular: Record<string, unknown> = { name: 'loop' };
    circular['self'] = circular;

    expect(
      JSON.parse(
        formatJson(
          record({ fields: { big: 10n, circular, a: shared, b: shared } }),
        ),
      ),
    ).toMatchObject({
      big: '10',
      circular: { name: 'loop', self: '[Circular]' },
      a: { id: 1 },
      b: { id: 1 },
    });
  });

  it('still finds bigints, errors and cycles nested deep in plain values', () => {
    const node: Record<string, unknown> = { name: 'node' };
    node['children'] = [{ parent: node }];

    const json = JSON.parse(
      formatJson(
        record({
          fields: {
            plain: 'text',
            when: new Date(0),
            deep: { list: [{ n: 5n }], failure: new Error('nested') },
            node,
          },
        }),
      ),
    ) as Record<string, unknown>;

    expect(json).toMatchObject({
      plain: 'text',
      when: '1970-01-01T00:00:00.000Z',
      deep: { list: [{ n: '5' }], failure: { message: 'nested' } },
      node: { name: 'node', children: [{ parent: '[Circular]' }] },
    });
  });
});

describe('formatPretty', () => {
  it('formats a readable line', () => {
    const line = formatPretty(
      record({ level: 'warn', fields: { host: 'db', port: 5432 } }),
    );

    expect(line).toMatch(
      /^\d\d:\d\d:\d\d\.006 WARN {2}\[database\] Connected host="db" port=5432$/,
    );
  });

  it('prints error stacks on following lines', () => {
    const error = new Error('outer', { cause: new Error('inner') });

    const [first, ...rest] = formatPretty(
      record({ fields: { err: error } }),
    ).split('\n');

    expect(first).toMatch(/err="outer"$/);
    expect(rest.join('\n')).toMatch(
      /^ {4}Error: outer[\s\S]*Caused by: Error: inner/,
    );
  });

  it('adds colors when asked', () => {
    expect(formatPretty(record(), { colors: true })).toContain('\x1b[32mINFO');
  });
});

describe('formatting errors with circular causes', () => {
  it('marks the cycle instead of overflowing the stack', () => {
    const first = new Error('first');
    const second = new Error('second', { cause: first });
    first.cause = second;
    const record: LogRecord = {
      time: new Date(0),
      level: 'error',
      logger: '',
      message: 'failed',
      fields: { err: first },
    };

    const json = JSON.parse(formatJson(record)) as {
      err: { message: string; cause: { message: string; cause: unknown } };
    };
    expect(json.err.message).toBe('first');
    expect(json.err.cause.message).toBe('second');
    expect(json.err.cause.cause).toBe('[Circular]');
    expect(formatPretty(record)).toContain('Caused by: [Circular]');
  });

  it('still repeats an error that appears twice without a cycle', () => {
    const shared = new Error('shared');
    const json = JSON.parse(
      formatJson({
        time: new Date(0),
        level: 'error',
        logger: '',
        message: 'failed',
        fields: { a: shared, b: shared },
      }),
    ) as { a: { message: string }; b: { message: string } };
    expect(json.b.message).toBe('shared');
  });
});
