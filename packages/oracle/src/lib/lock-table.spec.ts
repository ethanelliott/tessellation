import {
  createApplication,
  Locks,
  LockTimeoutError,
  provideConfigValues,
  provideLocks,
} from '@tessellation/core';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import { TestSchemas } from '../../test-schemas.js';
import { Database, provideDatabase, provideLockTable, sql } from '../index.js';

const schemas = new TestSchemas();
let url: string;

beforeAll(async () => {
  url = await schemas.create();
});

afterAll(() => schemas.drop());

interface Instance {
  readonly locks: Locks;
  readonly db: Database;
}

async function start(table: string): Promise<Instance> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        oracle: { url, max: 2 },
        locks: { backend: 'oracle', ttl: '1s' },
        logging: { level: 'silent' },
      }),
      provideDatabase(),
      provideLocks(),
      provideLockTable({ table }),
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  return { locks: app.injector.get(Locks), db: app.injector.get(Database) };
}

async function instances(): Promise<[Instance, Instance, string]> {
  const table = `locks_${crypto.randomUUID().replaceAll('-', '')}`;
  const [first, second] = await Promise.all([start(table), start(table)]);
  return [first, second, table];
}

describe('locks.backend: oracle', () => {
  it('keeps work on one instance at a time', async () => {
    const [first, second] = await instances();
    let running = 0;
    let most = 0;
    const work = async (): Promise<void> => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
    };
    await Promise.all(
      [first, second, first, second, first].map(({ locks }) =>
        locks.run('a', work),
      ),
    );
    expect(most).toBe(1);

    await first.locks.run('a', async () => {
      await expect(
        second.locks.run('a', work, { wait: '30ms' }),
      ).rejects.toBeInstanceOf(LockTimeoutError);
      expect(await second.locks.tryRun('b', () => 1)).toBe(1);
    });
  });

  it('takes the lock of an instance that died, and tells one that lost it', async () => {
    const [first, second, table] = await instances();
    const name = sql.identifier(table);
    await first.locks.run('a', async (signal) => {
      await new Promise((resolve) => setTimeout(resolve, 1300));
      expect(await second.locks.tryRun('a', () => 1)).toBeUndefined();

      await first.db.query(
        sql`update ${name} set holder = 'other', locked_until = systimestamp`,
      );
      await second.locks.run('a', async () => {
        await vi.waitFor(() => expect(signal.aborted).toBe(true), {
          timeout: 5000,
        });
      });
    });
    const { rows } = await first.db.query(sql`select * from ${name}`);
    expect(rows).toEqual([]);
  });

  it('makes the table once when many instances start together', async () => {
    const table = `locks_${crypto.randomUUID().replaceAll('-', '')}`;
    const started = await Promise.all(
      Array.from({ length: 6 }, () => start(table)),
    );
    const ran = await Promise.all(
      started.map(({ locks }, index) => locks.tryRun(`${index}`, () => true)),
    );
    expect(ran).toEqual(started.map(() => true));
  });

  it('refuses a table name it cannot use', () => {
    expect(() => provideLockTable({ table: 'Locks; --' })).toThrow(
      'a lowercase table name',
    );
  });
});
