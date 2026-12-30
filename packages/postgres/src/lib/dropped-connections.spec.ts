import { setTimeout as sleep } from 'node:timers/promises';

import {
  createApplication,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
} from '@tessellation/core';
import pg from 'pg';
import {
  describe,
  expect,
  it,
  onTestFinished,
  inject as provided,
  vi,
} from 'vitest';

import { Database, provideDatabase, sql } from '../index.js';

const url = provided('postgresUrl');

async function started(): Promise<{ db: Database; logs: LogRecord[] }> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({ postgres: { url } }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideDatabase(),
    ],
  });
  onTestFinished(() => app.stop());
  await app.start();
  return { db: app.injector.get(Database), logs };
}

async function drop(session: number | undefined): Promise<void> {
  const admin = new pg.Client(url);
  await admin.connect();
  await admin.query('select pg_terminate_backend($1)', [session]);
  await admin.end();
}

describe('a connection that drops during a transaction', () => {
  const session = sql`select pg_backend_pid()`;

  it.each([
    ['between its queries', (): Promise<unknown> => sleep(50)],
    [
      'during a query',
      (db: Database): Promise<unknown> => db.query(sql`select pg_sleep(30)`),
    ],
  ])('fails only that transaction, %s', async (_when, work) => {
    const { db, logs } = await started();
    const failed = db.transaction(async () => {
      const dropped = sleep(20).then(async () => drop(await held));
      const held = db.value<number>(session);
      await Promise.all([dropped, held.then(async () => work(db))]);
      await db.query(session);
    });
    await expect(failed).rejects.toThrow(/connection/);
    await vi.waitFor(() => {
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          message: 'Connection in use failed',
        }),
      );
    });
    expect(await db.value(sql`select 1`)).toBe(1);
  });
});
