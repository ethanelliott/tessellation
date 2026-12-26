import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  type Application,
  createApplication,
  type FinishedSpan,
  HealthService,
  inject,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfigValues,
  provideMetrics,
  type Provider,
  provideTracing,
} from '@tessellation/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  Database,
  type DatabaseOptions,
  defineDatabase,
  type MigrationModule,
  provideDatabase,
  type QueryResult,
  sql,
} from '../index.js';

const apps: Application[] = [];
let directory: string;
let file: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'sqlite-'));
  file = join(directory, 'data', 'app.db');
});

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  rmSync(directory, { recursive: true, force: true });
});

async function start(
  sqlite: Record<string, unknown> = {},
  extra: Provider[] = [],
  options: DatabaseOptions = {},
): Promise<{ app: Application; db: Database; logs: LogRecord[] }> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({ sqlite: { path: file, ...sqlite } }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideDatabase(options),
      ...extra,
    ],
  });
  apps.push(app);
  await app.start();
  return { app, db: app.injector.get(Database), logs };
}

function migrations(files: Record<string, string>): string {
  const folder = mkdtempSync(join(directory, 'migrations-'));
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(folder, name), text);
  }
  return folder;
}

describe('sql', () => {
  it('uses positional placeholders across embedded fragments', () => {
    const filter = sql`name = ${'a'}`;
    expect(sql`select * from items where ${filter} and size > ${2}`).toEqual(
      expect.objectContaining({
        text: 'select * from items where name = ? and size > ?',
        values: ['a', 2],
      }),
    );
  });
});

describe('Database', () => {
  it('queries with parameters, so values cannot inject SQL', async () => {
    const { db } = await start();
    await db.query(
      sql`create table items (id integer primary key, name text not null)`,
    );

    const evil = "x'); drop table items; --";
    const inserted = await db.one<{ id: number; name: string }>(
      sql`insert into items (name) values (${evil}) returning *`,
    );
    const plain = await db.query(
      sql`insert into items (name) values (${'plain'})`,
    );

    expect(inserted).toEqual({ id: 1, name: evil });
    expect(plain).toEqual({ rows: [], rowCount: 1, lastInsertRowid: 2 });
    expect(await db.value<number>(sql`select count(*) from items`)).toBe(2);
    expect(await db.many(sql`select name from items order by id`)).toEqual([
      { name: evil },
      { name: 'plain' },
    ]);
    await expect(db.query('select 1' as never)).rejects.toThrow(
      'must be sql`...` templates',
    );
  });

  it('expects at most one row from one(), and takes the first from first()', async () => {
    const { db } = await start();
    const twoRows = sql`select 1 as n union all select 2`;

    await expect(db.one(twoRows)).rejects.toThrow(
      'Expected at most one row, got 2. Use first()',
    );
    await expect(db.value(twoRows)).rejects.toThrow('Expected at most one row');
    expect(await db.first(twoRows)).toEqual({ n: 1 });
    expect(await db.one(sql`select 1 as n where 0`)).toBeUndefined();
  });

  it('converts booleans, dates, objects and bytes to SQLite values', async () => {
    const { db } = await start();
    const at = new Date('2026-12-07T10:00:00.000Z');

    const row = await db.one(
      sql`select ${true} as yes, ${false} as no, ${at} as at, ${{ a: [1] }} as json, ${new Uint8Array([1, 2])} as bytes, ${null} as missing, ${2n ** 40n} as big`,
    );

    expect(row).toEqual({
      yes: 1,
      no: 0,
      at: '2026-12-07T10:00:00.000Z',
      json: '{"a":[1]}',
      bytes: new Uint8Array([1, 2]),
      missing: null,
      big: 2 ** 40,
    });
    await expect(db.query(sql`select ${undefined}`)).rejects.toThrow(
      'Query parameter 1 is undefined; use null for a missing value.',
    );
  });

  it('commits and rolls back transactions, for every service inside', async () => {
    const { app, db } = await start();
    await db.query(sql`create table items (name text)`);
    class ItemsRepository {
      private readonly db = inject(Database);
      add(name: string): Promise<QueryResult<Record<string, unknown>>> {
        return this.db.query(sql`insert into items values (${name})`);
      }
    }
    const repository = app.injector.get(ItemsRepository);

    await db.transaction(async () => {
      await repository.add('kept');
      await db.query(sql`insert into items values (${'also kept'})`);
    });
    await expect(
      db.transaction(async () => {
        await repository.add('discarded');
        throw new Error('changed my mind');
      }),
    ).rejects.toThrow('changed my mind');

    expect(await db.many(sql`select name from items order by name`)).toEqual([
      { name: 'also kept' },
      { name: 'kept' },
    ]);
  });

  it('makes queries from outside wait for a running transaction', async () => {
    const { db } = await start();
    await db.query(sql`create table items (name text)`);
    const inside: PromiseWithResolvers<void> = Promise.withResolvers();
    const order: string[] = [];

    const transaction = db.transaction(async () => {
      await db.query(sql`insert into items values ('inside')`);
      await inside.promise;
      order.push('transaction done');
      throw new Error('rolled back');
    });
    const outside = db.many(sql`select name from items`).then((rows) => {
      order.push('outside read');
      return rows;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    inside.resolve();

    await expect(transaction).rejects.toThrow('rolled back');
    expect(await outside).toEqual([]);
    expect(order).toEqual(['transaction done', 'outside read']);
  });

  it('uses savepoints for nested transactions, one after another', async () => {
    const { db } = await start();
    await db.query(sql`create table items (name text)`);

    await db.transaction(
      async () => {
        await db.query(sql`insert into items values ('outer')`);
        await Promise.allSettled([
          db.transaction(async () => {
            await db.query(sql`insert into items values ('first')`);
            await new Promise((resolve) => setTimeout(resolve, 10));
            throw new Error('first fails');
          }),
          db.transaction(async () => {
            await db.query(sql`insert into items values ('second')`);
          }),
        ]);
      },
      { mode: 'exclusive' },
    );

    expect(await db.many(sql`select name from items`)).toEqual([
      { name: 'outer' },
      { name: 'second' },
    ]);
    await expect(
      db.transaction(async () => 1, { mode: 'serializable' as never }),
    ).rejects.toThrow('needs a mode of deferred, immediate or exclusive');
  });

  it('runs what afterCommit() was given once the transaction commits', async () => {
    const { db, logs } = await start();
    await db.query(sql`create table if not exists hooks (name text)`);
    const ran: string[] = [];
    const note = (name: string) => async (): Promise<void> => {
      const count = await db.value(sql`select count(*) from hooks`);
      ran.push(`${name} ${String(count)} ${String(db.inTransaction)}`);
    };

    await db.afterCommit(note('outside'));
    await db.transaction(async () => {
      await db.afterCommit(note('first'));
      await db.query(sql`insert into hooks values ('a')`);
      await db.transaction(async () => db.afterCommit(note('nested')));
      await expect(
        db.transaction(async () => {
          await db.afterCommit(note('undone'));
          throw new Error('no');
        }),
      ).rejects.toThrow('no');
      await db.afterCommit(() => {
        throw new Error('mail server down');
      });
      await db.afterCommit(() => db.transaction(note('own transaction')));
      expect(ran).toEqual(['outside 0 false']);
    });
    await expect(
      db.transaction(async () => {
        await db.afterCommit(note('rolled back'));
        throw new Error('no');
      }),
    ).rejects.toThrow('no');

    expect(ran).toEqual([
      'outside 0 false',
      'first 1 false',
      'nested 1 false',
      'own transaction 1 true',
    ]);
    expect(
      logs.find((record) => record.message.includes('afterCommit()'))?.fields[
        'err'
      ],
    ).toMatchObject({ message: 'mail server down' });
  });

  it('runs afterCommit() functions inside a test transaction', async () => {
    const { db } = await start();
    await db.query(sql`create table if not exists hooks (name text)`);
    const test = await db.testTransaction();
    const ran: string[] = [];

    await db.transaction(async () => {
      await db.afterCommit(() => db.transaction(async () => ran.push('ran')));
      expect(ran).toEqual([]);
    });

    await test.rollback();
    expect(ran).toEqual(['ran']);
  });

  it('streams rows in batches, and stops when the loop does', async () => {
    const { db } = await start();
    const numbers = sql`with recursive n(i) as (select 1 union all select i + 1 from n where i < ${25}) select i from n`;

    const all: number[] = [];
    for await (const { i } of db.stream<{ i: number }>(numbers, {
      batch: 10,
    })) {
      all.push(i);
    }
    expect(all).toEqual(Array.from({ length: 25 }, (_, index) => index + 1));

    for await (const { i } of db.stream<{ i: number }>(numbers, { batch: 5 })) {
      if (i === 7) {
        break;
      }
    }
    await db.transaction(async () => {
      let last = 0;
      for await (const { i } of db.stream<{ i: number }>(numbers)) {
        last = i;
        await db.query(sql`select 1`);
      }
      expect(last).toBe(25);
    });
    await expect(db.value(sql`select 2`)).resolves.toBe(2);
    await expect(db.stream(sql`select * from missing`).next()).rejects.toThrow(
      /missing/,
    );
    await expect(db.stream(numbers, { batch: 0 }).next()).rejects.toThrow(
      'batch must be a whole number of 1 or more, not 0.',
    );
    await expect(db.value(sql`select 3`)).resolves.toBe(3);
  });

  it('refuses queries from work that outlives its transaction', async () => {
    const { db } = await start();
    await db.query(sql`create table items (name text)`);
    const stray: PromiseWithResolvers<void> = Promise.withResolvers();
    let late: Promise<unknown> | undefined;

    await db.transaction(async () => {
      late = stray.promise.then(() =>
        db.query(sql`insert into items values ('stray')`),
      );
    });
    stray.resolve();

    await expect(late).rejects.toThrow(
      'belongs to a transaction that has already ended',
    );
    expect(await db.many(sql`select name from items`)).toEqual([]);
  });

  it('enforces foreign keys and uses write-ahead logging', async () => {
    const { db } = await start();
    await db.query(sql`create table parents (id integer primary key)`);
    await db.query(
      sql`create table children (parent integer references parents (id))`,
    );

    await expect(
      db.query(sql`insert into children values (${7})`),
    ).rejects.toThrow('FOREIGN KEY constraint failed');
    expect(await db.value(sql`pragma journal_mode`)).toBe('wal');
  });

  it('copies the database with backup()', async () => {
    const { db } = await start();
    await db.query(sql`create table items (name text)`);
    await db.query(sql`insert into items values ('saved')`);
    const copy = join(directory, 'backups', 'copy.db');

    expect(await db.backup(copy)).toBeGreaterThan(0);

    const opened = new DatabaseSync(copy, { readOnly: true });
    expect(opened.prepare('select name from items').all()).toEqual([
      { name: 'saved' },
    ]);
    opened.close();
  });

  it('fails to start clearly without a path', async () => {
    const app = createApplication({ providers: [provideDatabase()] });
    apps.push(app);

    await expect(app.start()).rejects.toThrow(
      'Set sqlite.path, or pass path to provideDatabase()',
    );
  });

  it('takes options in code, overridden by config', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({ sqlite: { journalMode: 'delete' } }),
        provideDatabase({ path: ':memory:', journalMode: 'truncate' }),
      ],
    });
    apps.push(app);
    await app.start();
    const db = app.injector.get(Database);

    expect(await db.value(sql`pragma journal_mode`)).toBe('memory');
    await db.query(sql`create table items (name text)`);
    expect(await db.value(sql`select count(*) from items`)).toBe(0);
  });

  describe('migrations', () => {
    it('applies migrations once, in order, and reports failures', async () => {
      const folder = migrations({
        '001_items.sql': 'create table items (name text);',
        '002_seed.sql': "insert into items values ('seeded');",
      });

      const { logs, app } = await start({ migrations: folder });
      expect(
        logs
          .filter((record) => record.message === 'Applied migration')
          .map((record) => record.fields['migration']),
      ).toEqual(['001_items.sql', '002_seed.sql']);
      await app.stop();

      writeFileSync(
        join(folder, '003_broken.sql'),
        "insert into items values ('partial'); insert into missing_table values (1);",
      );
      await expect(start({ migrations: folder })).rejects.toThrow(
        'Migration 003_broken.sql failed.',
      );
      const { db } = await start();
      expect(
        await db.many(
          sql`select name from tessellation_migrations order by name`,
        ),
      ).toEqual([{ name: '001_items.sql' }, { name: '002_seed.sql' }]);
      expect(await db.many(sql`select name from items`)).toEqual([
        { name: 'seeded' },
      ]);
    });

    it('refuses to start when an applied migration was changed', async () => {
      const folder = migrations({
        '001_items.sql': 'create table items (name text);',
      });
      const { app } = await start({ migrations: folder });
      await app.stop();

      writeFileSync(
        join(folder, '001_items.sql'),
        'create table items (name text, extra int);',
      );
      await expect(start({ migrations: folder })).rejects.toThrow(
        'Migration 001_items.sql was changed after it was applied',
      );

      writeFileSync(
        join(folder, '001_items.sql'),
        'create table items (name text);'.replaceAll('\n', '\r\n'),
      );
      await expect(start({ migrations: folder })).resolves.toBeDefined();
    });

    it('runs migrations marked no-transaction outside a transaction', async () => {
      const folder = migrations({
        '001_items.sql': 'create table items (name text);',
        '002_vacuum.sql':
          '-- Reclaims space.\n-- tessellation: no-transaction\nvacuum;',
      });

      const { logs, app } = await start({ migrations: folder });

      expect(
        logs
          .filter((record) => record.message === 'Applied migration')
          .map((record) => record.fields),
      ).toEqual([
        { migration: '001_items.sql', transactional: true },
        { migration: '002_vacuum.sql', transactional: false },
      ]);
      await app.stop();

      const plain = migrations({ '003_vacuum.sql': 'vacuum;' });
      await expect(start({ migrations: plain })).rejects.toThrow(
        'Migration 003_vacuum.sql failed.',
      );
    });

    it('runs migrations given in code, and knows their files as the same ones', async () => {
      const items = 'create table items (name text);';
      const source = 'export async function up() { throw new Error("again"); }';
      const seed: MigrationModule = {
        up: async (db) => {
          await db.query(sql`insert into items values (${'a'})`);
        },
        down: async (db) => {
          await db.query('delete from items where 1 = 1');
        },
      };
      const inCode = {
        migrations: { '002_seed.mjs': seed, '001_items.sql': items },
      };
      const folder = migrations({
        '001_items.sql': items,
        '002_seed.mjs': source,
      });

      const first = await start({ migrations: 'not/there' }, [], inCode);
      expect(await first.db.many(sql`select name from items`)).toEqual([
        { name: 'a' },
      ]);
      await first.app.stop();

      const files = await start({ migrations: folder });
      await expect(files.db.migrationStatus()).resolves.toMatchObject([
        { name: '001_items.sql', state: 'applied' },
        { name: '002_seed.mjs', state: 'applied' },
      ]);
      await files.app.stop();

      const last = await start({}, [], inCode);
      await expect(last.db.rollback()).resolves.toEqual(['002_seed.mjs']);
      expect(await last.db.value(sql`select count(*) from items`)).toBe(0);
      await last.app.stop();

      await expect(
        start({}, [], {
          migrations: { ...inCode.migrations, '001_items.sql': `${items} ` },
        }),
      ).rejects.toThrow(
        'Migration 001_items.sql was changed after it was applied',
      );
    });

    it.each([
      { name: '001_items', migration: 'create table items (name text);' },
      { name: '001_items.ts', migration: 'create table items (name text);' },
      {
        name: '001_items.sql',
        migration: { up: async () => Promise.resolve() },
      },
    ])(
      'refuses migrations in code without the name of their file: $name',
      async ({ name, migration }) => {
        await expect(
          start({}, [], { migrations: { [name]: migration } }),
        ).rejects.toThrow(`Migration "${name}" must have the name of its file`);
      },
    );

    it('runs module migrations with parameters, rows and down', async () => {
      const folder = migrations({
        '001_items.sql': 'create table items (name text);',
        '002_seed.mjs': [
          'export async function up(db) {',
          "  await db.query({ text: 'insert into items values (?), (?)', values: ['a', 'b'] });",
          "  const [{ n }] = await db.query({ text: 'select count(*) as n from items where name <> ?', values: ['z'] });",
          "  await db.query({ text: 'insert into items values (?)', values: [`count ${n}`] });",
          '}',
          'export async function down(db) {',
          "  await db.query({ text: 'delete from items where name like ?', values: ['%'] });",
          '}',
        ].join('\n'),
      });

      const { db } = await start({ migrations: folder });
      expect(await db.many(sql`select name from items order by name`)).toEqual([
        { name: 'a' },
        { name: 'b' },
        { name: 'count 2' },
      ]);

      await expect(db.rollback()).resolves.toEqual(['002_seed.mjs']);
      expect(await db.value(sql`select count(*) from items`)).toBe(0);
    });

    it('reports migration status without applying anything', async () => {
      const folder = migrations({});
      const { db } = await start({ migrations: folder });
      writeFileSync(
        join(folder, '001_items.sql'),
        'create table items (name text);',
      );
      writeFileSync(
        join(folder, '002_more.sql'),
        'alter table items add column size int;',
      );
      expect((await db.migrationStatus()).map((entry) => entry.state)).toEqual([
        'pending',
        'pending',
      ]);

      await db.migrate();
      writeFileSync(join(folder, '002_more.sql'), 'select 1;');
      writeFileSync(join(folder, '003_new.sql'), 'select 2;');
      rmSync(join(folder, '001_items.sql'));

      expect(await db.migrationStatus()).toEqual([
        {
          name: '001_items.sql',
          state: 'missing',
          appliedAt: expect.any(Date),
        },
        { name: '002_more.sql', state: 'changed', appliedAt: expect.any(Date) },
        { name: '003_new.sql', state: 'pending' },
      ]);
      expect(
        await db.value(sql`select count(*) from tessellation_migrations`),
      ).toBe(2);
    });
  });

  it('reports readiness, metrics, spans and slow queries', async () => {
    const spans: FinishedSpan[] = [];
    const { app, db, logs } = await start({ slowQuery: 0 }, [
      provideMetrics({ processMetrics: false }),
      provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
    ]);

    await db.value(sql`select ${1}`);

    const readiness = await app.injector.get(HealthService).readiness();
    expect(readiness.checks['sqlite'].status).toBe('up');
    const metrics = await app.injector.get(MetricsRegistry).render();
    expect(metrics).toContain(
      'db_query_duration_seconds_count{database="sqlite",operation="SELECT",outcome="success"} 1',
    );
    expect(spans.find((span) => span.name === 'db SELECT')).toMatchObject({
      kind: 'client',
      attributes: { 'db.system': 'sqlite', 'db.query.text': 'select ?' },
    });
    expect(
      logs.find((record) => record.message === 'Slow query')?.fields,
    ).toMatchObject({ operation: 'SELECT', query: 'select ?' });
  });

  it('runs a database defined by name, with its own config and transactions', async () => {
    const Cache = defineDatabase('cache');
    const { app, db } = await start({}, [
      provideDatabase(Cache, { path: join(directory, 'cache.db') }),
    ]);
    const cache = app.injector.get(Cache);
    await db.query(sql`create table items (name text)`);
    await cache.query(sql`create table items (name text)`);

    await db.transaction(async () => {
      await db.query(sql`insert into items values (${'main'})`);
      await cache.query(sql`insert into items values (${'cache'})`);
    });

    expect(cache.name).toBe('cache');
    expect(await db.many(sql`select name from items`)).toEqual([
      { name: 'main' },
    ]);
    expect(await cache.many(sql`select name from items`)).toEqual([
      { name: 'cache' },
    ]);
    const readiness = await app.injector.get(HealthService).readiness();
    expect(readiness.checks['cache'].status).toBe('up');
  });
});
