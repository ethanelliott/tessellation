import {
  type Application,
  createApplication,
  defineTopic,
  type InjectionToken,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfig,
  provideConfigValues,
  type Topic,
  TopicsConfig,
} from '@tessellation/core';
import { randomHex } from '@tessellation/core/integration';
import pg from 'pg';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  inject as provided,
  vi,
} from 'vitest';

import { Database, provideDatabase, provideTopics } from '../index.js';

const url = provided('postgresUrl');
const apps: Application[] = [];
let prefix: string;

beforeEach(() => {
  prefix = `test-${randomHex(6)}`;
});

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(
  postgres: Record<string, unknown> = { url },
): Promise<{ app: Application; logs: LogRecord[] }> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({ postgres: { ...postgres, max: 1 } }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideDatabase(),
      provideConfig(TopicsConfig, { backend: 'postgres' }),
      provideTopics({ prefix }),
    ],
  });
  apps.push(app);
  await app.start();
  return { app, logs };
}

function received<T>(
  { app }: { app: Application },
  topic: InjectionToken<Topic<T>>,
): T[] {
  const values: T[] = [];
  app.injector.get(topic).subscribe((value) => {
    values.push(value);
  });
  return values;
}

async function listening(count: number): Promise<number[]> {
  const client = new pg.Client(url);
  await client.connect();
  try {
    return await vi.waitFor(async () => {
      const { rows } = await client.query<{ pid: number }>(
        `select pid from pg_stat_activity where query like $1 and pid <> pg_backend_pid()`,
        [`listen "${prefix}%`],
      );
      expect(rows).toHaveLength(count);
      return rows.map(({ pid }) => pid);
    });
  } finally {
    await client.end();
  }
}

async function disconnect(pids: number[]): Promise<void> {
  const client = new pg.Client(url);
  await client.connect();
  await client.query(
    'select pg_terminate_backend(pid) from unnest($1::int[]) as pid',
    [pids],
  );
  await client.end();
}

describe('provideTopics', () => {
  it('publishes outside the transaction it is called in', async () => {
    const Words = defineTopic<string>('words');
    const [one, two] = [await start(), await start()];
    const there = received(two, Words);
    await listening(1);
    const topic = one.app.injector.get(Words);
    await expect(
      one.app.injector.get(Database).transaction(() => {
        topic.publish('sent');
        return Promise.reject(new Error('undone'));
      }),
    ).rejects.toThrow('undone');
    await vi.waitFor(() => {
      expect(there).toEqual(['sent']);
    });
  });

  it('listens with settings that are given one by one', async () => {
    const { hostname, port, username, password, pathname } = new URL(url);
    const settings = {
      host: hostname,
      port: port === '' ? 5432 : Number(port),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
      database: pathname.slice(1),
    };
    const Words = defineTopic<string>('words');
    const [one, two] = [await start(settings), await start(settings)];
    const there = received(two, Words);
    await listening(1);

    one.app.injector.get(Words).publish('hello');

    await vi.waitFor(() => {
      expect(there).toEqual(['hello']);
    });
    expect([...one.logs, ...two.logs].filter(isWarning)).toEqual([]);
  });

  it('carries values between instances once, in order, whatever their size', async () => {
    const Words = defineTopic<string>('words');
    const [one, two] = [await start(), await start()];
    const here = received(one, Words);
    const there = received(two, Words);
    await listening(2);

    const long = `${'a'.repeat(2599)}${'😀é'.repeat(9000)}`;
    const values = ['tick', 'tick', long, '', 'last'];
    for (const value of values) {
      one.app.injector.get(Words).publish(value);
    }

    await vi.waitFor(() => {
      expect(there).toEqual(values);
    });
    expect(here).toEqual(values);
    expect([...one.logs, ...two.logs].filter(isWarning)).toEqual([]);
  });

  it('keeps topics apart, with names of any length', async () => {
    const name = `a${'b'.repeat(80)}`;
    const First = defineTopic<number>(`${name}1`);
    const Second = defineTopic<number>(`${name}2`);
    const [one, two] = [await start(), await start()];
    const first = received(two, First);
    const second = received(two, Second);
    const publish = one.app.injector.get(Second);
    await vi.waitFor(() => {
      publish.publish(2);
      expect(second).toContain(2);
    });
    expect(first).toEqual([]);
  });

  it('listens again after losing the connection', async () => {
    const Words = defineTopic<string>('words');
    const [one, two] = [await start(), await start()];
    const there = received(two, Words);
    const topic = one.app.injector.get(Words);
    await disconnect(await listening(2));

    await vi.waitFor(
      () => {
        topic.publish('back');
        expect(there).toContain('back');
      },
      { timeout: 5000 },
    );
    expect(two.logs.find(isWarning)?.message).toBe(
      'Lost the connection that listens for notifications',
    );
  });
});

function isWarning({ level }: LogRecord): boolean {
  return level === 'warn' || level === 'error';
}
