import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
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
  runCommand,
} from '@tessellation/core';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  Database,
  type DatabaseOptions,
  defineDatabase,
  type MigrationModule,
  PostgresDatabase,
  provideDatabase,
  type QueryResult,
  sql,
} from '../index.js';

let pglite: PGlite;
let server: PGLiteSocketServer;
let port: number;

beforeAll(async () => {
  pglite = await PGlite.create();
  server = new PGLiteSocketServer({
    db: pglite,
    port: 0,
    host: '127.0.0.1',
    maxConnections: 4,
  });
  await server.start();
  port = Number(server.getServerConn().split(':').at(-1));
});

afterAll(async () => {
  await server.stop();
  await pglite.close();
});

const apps: Application[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
  await pglite.exec(
    'deallocate all; drop table if exists items; drop table if exists tessellation_migrations;',
  );
});

async function start(
  postgres: Record<string, unknown> = {},
  extra: Provider[] = [],
  options: DatabaseOptions = {},
): Promise<{ app: Application; db: Database; logs: LogRecord[] }> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({
        postgres: {
          url: `postgres://postgres@127.0.0.1:${port}/postgres`,
          max: 1,
          ...postgres,
        },
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideDatabase(options),
      ...extra,
    ],
  });
  apps.push(app);
  await app.start();
  return { app, db: app.injector.get(Database), logs };
}

describe('sql', () => {
  it('numbers parameters across embedded fragments', () => {
    const filter = sql`owner = ${'ada'} and done = ${false}`;
    const query = sql`select * from ${sql.identifier('my "table"')} where ${filter} limit ${10}`;

    expect(query.text).toBe(
      'select * from "my ""table""" where owner = $1 and done = $2 limit $3',
    );
    expect(query.values).toEqual(['ada', false, 10]);
  });

  it('joins fragments', () => {
    const columns = sql.join(
      ['id', 'name'].map((name) => sql.identifier(name)),
    );
    const values = sql.join([sql`${1}`, sql`${'x'}`]);

    expect(sql`select ${columns} from t where (a, b) = (${values})`.text).toBe(
      'select "id", "name" from t where (a, b) = ($1, $2)',
    );
  });
});

describe('Database', () => {
  it('queries with parameters, so values cannot inject SQL', async () => {
    const { db } = await start();
    await db.query(
      sql`create table items (id serial primary key, name text not null)`,
    );

    const evil = "x'); drop table items; --";
    const inserted = await db.one<{ id: number; name: string }>(
      sql`insert into items (name) values (${evil}) returning *`,
    );

    expect(inserted).toEqual({ id: 1, name: evil });
    expect(await db.value<string>(sql`select count(*)::int from items`)).toBe(
      1,
    );
    expect(await db.many(sql`select name from items`)).toEqual([
      { name: evil },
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
    expect(await db.one(sql`select 1 as n where false`)).toBeUndefined();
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

  it('uses savepoints for nested transactions', async () => {
    const { db } = await start();
    await db.query(sql`create table items (name text)`);

    await db.transaction(
      async () => {
        await db.query(sql`insert into items values ('outer')`);
        await expect(
          db.transaction(async () => {
            await db.query(sql`insert into items values ('inner')`);
            throw new Error('inner fails');
          }),
        ).rejects.toThrow('inner fails');
      },
      { isolation: 'serializable' },
    );

    expect(await db.many(sql`select name from items`)).toEqual([
      { name: 'outer' },
    ]);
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

  it('throws when a caught query error rolled the transaction back', async () => {
    const { db } = await start();
    await db.query(sql`create table entries (id int primary key)`);

    const lost = db.transaction(async () => {
      await db.query(sql`insert into entries values (1)`);
      await expect(db.query(sql`select 1 / 0`)).rejects.toThrow(
        'division by zero',
      );
      await expect(db.query(sql`select 1`)).rejects.toThrow('aborted');
    });
    await expect(lost).rejects.toMatchObject({
      message: expect.stringContaining('was rolled back') as string,
      cause: { message: 'division by zero' },
    });

    await db.transaction(async () => {
      await db.query(sql`insert into entries values (2)`);
      await expect(
        db.transaction(async () => db.query(sql`select 1 / 0`)),
      ).rejects.toThrow('division by zero');
    });
    expect(await db.many(sql`select id from entries`)).toEqual([{ id: 2 }]);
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

    await expect(
      db.transaction(async () => {
        await db.query(sql`insert into items values ('next')`);
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(await db.many(sql`select name from items`)).toEqual([]);
  });

  it('runs parallel nested transactions one after another', async () => {
    const { db } = await start();
    await db.query(sql`create table items (name text)`);

    await db.transaction(async () => {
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
    });

    expect(await db.many(sql`select name from items`)).toEqual([
      { name: 'second' },
    ]);
  });

  it('applies migrations once, in order, and reports failures', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'migrations-'));
    directories.push(directory);
    writeFileSync(
      join(directory, '001_items.sql'),
      'create table items (name text);',
    );
    writeFileSync(
      join(directory, '002_seed.sql'),
      "insert into items values ('seeded');",
    );

    const { logs, app } = await start({ migrations: directory });
    expect(
      logs
        .filter((r) => r.message === 'Applied migration')
        .map((r) => r.fields['migration']),
    ).toEqual(['001_items.sql', '002_seed.sql']);
    await app.stop();

    writeFileSync(
      join(directory, '003_broken.sql'),
      'insert into missing_table values (1);',
    );
    await expect(start({ migrations: directory })).rejects.toThrow(
      'Migration 003_broken.sql failed.',
    );
    const { db } = await start();
    expect(
      await db.many(
        sql`select name from tessellation_migrations order by name`,
      ),
    ).toEqual([{ name: '001_items.sql' }, { name: '002_seed.sql' }]);
    expect(await db.value(sql`select count(*)::int from items`)).toBe(1);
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
    const directory = mkdtempSync(join(tmpdir(), 'migrations-'));
    directories.push(directory);
    writeFileSync(join(directory, '001_items.sql'), items);
    writeFileSync(join(directory, '002_seed.mjs'), source);

    const first = await start({ migrations: 'not/there' }, [], inCode);
    expect(await first.db.many(sql`select name from items`)).toEqual([
      { name: 'a' },
    ]);
    await first.app.stop();

    const files = await start({ migrations: directory });
    await expect(files.db.migrationStatus()).resolves.toMatchObject([
      { name: '001_items.sql', state: 'applied' },
      { name: '002_seed.mjs', state: 'applied' },
    ]);
    await files.app.stop();

    const last = await start({}, [], inCode);
    await expect(last.db.rollback()).resolves.toEqual(['002_seed.mjs']);
    expect(await last.db.value(sql`select count(*)::int from items`)).toBe(0);
    await last.app.stop();

    await expect(
      start({}, [], {
        migrations: { ...inCode.migrations, '001_items.sql': `${items} ` },
      }),
    ).rejects.toThrow(
      'Migration 001_items.sql was changed after it was applied',
    );
  });

  it('runs module migrations with parameters, rows and down', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'migrations-'));
    directories.push(directory);
    writeFileSync(
      join(directory, '001_items.sql'),
      'create table items (name text);',
    );
    writeFileSync(
      join(directory, '002_seed.mjs'),
      [
        'export async function up(db) {',
        "  await db.query({ text: 'insert into items values ($1), ($2)', values: ['a', 'b'] });",
        "  const [{ n }] = await db.query('select 1; select count(*)::int as n from items');",
        "  await db.query({ text: 'insert into items values ($1)', values: [`count ${n}`] });",
        '}',
        'export async function down(db) {',
        "  await db.query({ text: 'delete from items where name like $1', values: ['%'] });",
        '}',
      ].join('\n'),
    );

    const { db } = await start({ migrations: directory });
    expect(await db.many(sql`select name from items order by name`)).toEqual([
      { name: 'a' },
      { name: 'b' },
      { name: 'count 2' },
    ]);

    await expect(db.rollback()).resolves.toEqual(['002_seed.mjs']);
    expect(await db.value(sql`select count(*)::int from items`)).toBe(0);
  });

  describe('transaction retries', () => {
    const conflict = sql`do $$ begin raise exception 'could not serialize access' using errcode = '40001'; end $$`;

    it('runs the transaction again after a serialization failure', async () => {
      const { db, logs } = await start();
      await db.query(sql`create table items (name text)`);
      let attempts = 0;

      const result = await db.transaction(
        async () => {
          attempts += 1;
          await db.query(sql`insert into items values (${`try ${attempts}`})`);
          if (attempts < 3) {
            await db.query(conflict);
          }
          return attempts;
        },
        { retries: 2 },
      );

      expect(result).toBe(3);
      expect(await db.many(sql`select name from items`)).toEqual([
        { name: 'try 3' },
      ]);
      expect(
        logs
          .filter((record) => record.message === 'Retrying transaction')
          .map((record) => record.fields),
      ).toMatchObject([
        { sqlState: '40001', attempt: 1, retries: 2 },
        { sqlState: '40001', attempt: 2, retries: 2 },
      ]);
    });

    it('gives up after the last retry, and does not retry other errors', async () => {
      const { db } = await start();
      let attempts = 0;

      await expect(
        db.transaction(
          async () => {
            attempts += 1;
            await db.query(conflict);
          },
          { retries: 1 },
        ),
      ).rejects.toMatchObject({ code: '40001' });
      expect(attempts).toBe(2);

      attempts = 0;
      await expect(
        db.transaction(
          async () => {
            attempts += 1;
            await db.query(sql`select * from missing_table`);
          },
          { retries: 3 },
        ),
      ).rejects.toMatchObject({ code: '42P01' });
      expect(attempts).toBe(1);
    });

    it('does not retry by default, and takes the default from config', async () => {
      const { db, app } = await start();
      let attempts = 0;
      await expect(
        db.transaction(async () => {
          attempts += 1;
          await db.query(conflict);
        }),
      ).rejects.toMatchObject({ code: '40001' });
      expect(attempts).toBe(1);
      await app.stop();

      const configured = await start({ transactionRetries: 1 });
      attempts = 0;
      await configured.db.transaction(async () => {
        attempts += 1;
        if (attempts === 1) {
          await configured.db.query(conflict);
        }
      });
      expect(attempts).toBe(2);
    });

    it('retries from the outermost transaction', async () => {
      const { db } = await start();
      let outer = 0;
      let inner = 0;

      await db.transaction(
        async () => {
          outer += 1;
          await db.transaction(
            async () => {
              inner += 1;
              if (inner === 1) {
                await db.query(conflict);
              }
            },
            { retries: 5 },
          );
        },
        { retries: 1 },
      );

      expect([outer, inner]).toEqual([2, 2]);
    });

    it('rejects invalid retries', async () => {
      const { db } = await start();
      await expect(
        db.transaction(async () => undefined, { retries: -1 }),
      ).rejects.toThrow('whole number of 0 or more');
    });
  });

  describe('migration safety', () => {
    function migrations(files: Record<string, string>): string {
      const directory = mkdtempSync(join(tmpdir(), 'migrations-'));
      directories.push(directory);
      for (const [name, text] of Object.entries(files)) {
        writeFileSync(join(directory, name), text);
      }
      return directory;
    }

    it('refuses to start when an applied migration was changed', async () => {
      const directory = migrations({
        '001_items.sql': 'create table items (name text);',
      });
      const { app } = await start({ migrations: directory });
      await app.stop();

      writeFileSync(
        join(directory, '001_items.sql'),
        'create table items (name text, extra int);',
      );
      await expect(start({ migrations: directory })).rejects.toThrow(
        'Migration 001_items.sql was changed after it was applied',
      );

      writeFileSync(
        join(directory, '001_items.sql'),
        'create table items (name text);'.replaceAll('\n', '\r\n'),
      );
      await expect(start({ migrations: directory })).resolves.toBeDefined();
    });

    it('runs migrations marked no-transaction outside a transaction', async () => {
      const directory = migrations({
        '001_items.sql': 'create table items (name text);',
        '002_vacuum.sql':
          '-- Reclaims space.\n-- tessellation: no-transaction\nvacuum items;',
      });

      const { logs, app } = await start({ migrations: directory });

      expect(
        logs
          .filter((record) => record.message === 'Applied migration')
          .map((record) => record.fields),
      ).toEqual([
        { migration: '001_items.sql', transactional: true },
        { migration: '002_vacuum.sql', transactional: false },
      ]);
      await app.stop();

      const plain = migrations({ '001_vacuum.sql': 'vacuum items;' });
      await expect(start({ migrations: plain })).rejects.toThrow(
        'Migration 001_vacuum.sql failed.',
      );
    });

    it('does not limit migrations to statementTimeout', async () => {
      const directory = migrations({
        '001_items.sql':
          "create table items as select current_setting('statement_timeout') as name;",
      });

      const { db } = await start({
        migrations: directory,
        statementTimeout: '5s',
      });

      expect(await db.one(sql`select name from items`)).toEqual({ name: '0' });
    });

    it('reports migration status without applying anything', async () => {
      const directory = migrations({});
      const { db } = await start({ migrations: directory });
      writeFileSync(
        join(directory, '001_items.sql'),
        'create table items (name text);',
      );
      writeFileSync(
        join(directory, '002_more.sql'),
        'alter table items add column size int;',
      );
      expect((await db.migrationStatus()).map((entry) => entry.state)).toEqual([
        'pending',
        'pending',
      ]);

      await db.migrate();
      writeFileSync(join(directory, '002_more.sql'), 'select 1;');
      writeFileSync(join(directory, '003_new.sql'), 'select 2;');
      rmSync(join(directory, '001_items.sql'));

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
        await db.value(sql`select count(*)::int from tessellation_migrations`),
      ).toBe(2);
    });

    it('lists and undoes migrations from the application, without starting it', async () => {
      const given: DatabaseOptions = {
        migrations: {
          '001_items.ts': {
            up: async (db) => {
              await db.query('create table items (id int)');
            },
            down: async (db) => {
              await db.query('drop table items');
            },
          },
        },
      };
      const providers = (): Provider[] => [
        provideConfigValues({
          postgres: {
            url: `postgres://postgres@127.0.0.1:${port}/postgres`,
            max: 1,
          },
          logging: { level: 'error' },
        }),
        ...provideDatabase(given),
      ];
      {
        await using started = createApplication({ providers: providers() });
        await started.start();
      }
      const write = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      try {
        for (const command of ['migrations', 'rollback', 'migrations']) {
          await using app = createApplication({ providers: providers() });
          expect(await runCommand(app, [command])).toBe(0);
        }
        expect(write.mock.calls.join('')).toMatch(
          /^postgres\n {2}applied {2}001_items.ts .+Z\nRolled back 001_items.ts\npostgres\n {2}pending {2}001_items.ts\n$/,
        );
      } finally {
        write.mockRestore();
      }
    });

    it('tells doctor what the migrations would do', async () => {
      const directory = migrations({});
      const { app } = await start({ migrations: directory });
      writeFileSync(join(directory, '001_items.sql'), 'select 1;');
      const write = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      try {
        expect(await runCommand(app, ['doctor', '--connect'])).toBe(0);
        expect(write.mock.calls.join('')).toContain(
          'Starting the application will change postgres with these migrations: 001_items.sql.',
        );
      } finally {
        write.mockRestore();
      }
    });
  });

  it('stops at once while it tries to connect', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({
          postgres: {
            url: 'postgres://postgres@127.0.0.1:1/postgres',
            connectAttempts: 100,
          },
          logging: { level: 'silent' },
        }),
        provideDatabase(),
      ],
    });
    const started = app.start();
    await sleep(1000);
    const stoppedAt = performance.now();
    const [start] = await Promise.allSettled([started, app.stop()]);

    expect(start).toMatchObject({ reason: { name: 'ApplicationStateError' } });
    expect(performance.now() - stoppedAt).toBeLessThan(400);
  });

  it('fails to start clearly when the database is unreachable', async () => {
    await expect(
      start({
        url: 'postgres://postgres@127.0.0.1:1/postgres',
        connectionTimeout: '500ms',
        connectAttempts: 2,
      }),
    ).rejects.toThrow('Could not connect to PostgreSQL.');
  });

  it('runs a database defined by name, configured under its own section', async () => {
    const Reporting = defineDatabase('reporting');
    const app = createApplication({
      providers: [
        provideConfigValues({
          reporting: {
            url: `postgres://postgres@127.0.0.1:${port}/postgres`,
            max: 1,
          },
        }),
        provideMetrics({ processMetrics: false }),
        provideDatabase(Reporting),
      ],
    });
    apps.push(app);
    await app.start();
    const reporting = app.injector.get(Reporting);

    expect(reporting).toBeInstanceOf(PostgresDatabase);
    expect(reporting.name).toBe('reporting');
    expect(await reporting.value(sql`select ${2}::int`)).toBe(2);
    expect(
      (await app.injector.get(HealthService).readiness()).checks['reporting']
        .status,
    ).toBe('up');
    expect(await app.injector.get(MetricsRegistry).render()).toContain(
      'db_query_duration_seconds_count{database="reporting",operation="SELECT",outcome="success"} 1',
    );
    expect(() => app.injector.get(Database)).toThrow();
  });

  it('reports readiness, metrics, spans and slow queries', async () => {
    const spans: FinishedSpan[] = [];
    const { app, db, logs } = await start({ slowQuery: 0 }, [
      provideMetrics({ processMetrics: false }),
      provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
    ]);

    await db.value(sql`select ${1}::int`);

    const readiness = await app.injector.get(HealthService).readiness();
    expect(readiness.checks['postgres'].status).toBe('up');
    const metrics = await app.injector.get(MetricsRegistry).render();
    expect(metrics).toContain(
      'db_query_duration_seconds_count{database="postgres",operation="SELECT",outcome="success"} 1',
    );
    expect(metrics).toMatch(
      /db_pool_connections\{database="postgres",state="idle"\} 1/,
    );
    expect(spans[0]).toMatchObject({
      name: 'db SELECT',
      kind: 'client',
      attributes: {
        'db.system': 'postgresql',
        'db.query.text': 'select $1::int',
      },
    });
    expect(
      logs.find((record) => record.message === 'Slow query')?.fields,
    ).toMatchObject({
      operation: 'SELECT',
      query: 'select $1::int',
    });
  });
});

describe('prepared statements', () => {
  const names = async (db: Database): Promise<string[]> =>
    (
      await db.many<{ statement: string }>(
        sql`select statement from pg_prepared_statements where name like 'tessellation%' order by name`,
      )
    ).map(({ statement }) => statement);

  it('prepares the queries that repeat, up to the limit', async () => {
    const { db } = await start({ preparedStatements: 2 });

    for (const value of [1, 2, 3]) {
      expect(await db.value(sql`select ${value}::int`)).toBe(value);
      expect(await db.value(sql`select ${value}::int + 1`)).toBe(value + 1);
      expect(await db.value(sql`select ${value}::int + 2`)).toBe(value + 2);
      await db.value(sql`select 1`);
    }
    await db.value(sql`select ${1}::int + 3`);

    expect(await names(db)).toEqual(['select $1::int', 'select $1::int + 1']);
  });

  it('prepares nothing by default', async () => {
    const { db } = await start();

    for (const value of [1, 2, 3]) {
      await db.value(sql`select ${value}::int`);
    }

    expect(await names(db)).toEqual([]);
  });

  it('recovers when a migration changes what a query returns', async () => {
    const { db } = await start({ preparedStatements: 10 });
    const find = async (): Promise<unknown> =>
      db.value(sql`select ${1}::int + 1`);
    await find();
    await find();
    const query = vi.spyOn(db.pool, 'query').mockImplementationOnce(() => {
      throw Object.assign(
        new Error('cached plan must not change result type'),
        {
          routine: 'RevalidateCachedQuery',
        },
      );
    });

    expect(await find()).toBe(2);
    expect(await find()).toBe(2);

    expect(
      query.mock.calls.map(([sent]) => (sent as { name?: string }).name),
    ).toEqual(['tessellation_1', undefined, 'tessellation_2']);
  });
});
