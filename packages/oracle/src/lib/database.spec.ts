import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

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
  beforeEach,
  describe,
  expect,
  it,
  inject as provided,
  vi,
} from 'vitest';

import { TestSchemas } from '../../test-schemas.js';
import {
  Database,
  type DatabaseOptions,
  defineDatabase,
  type MigrationModule,
  OracleDatabase,
  out,
  provideDatabase,
  type QueryResult,
  returning,
  sql,
} from '../index.js';

const schemas = new TestSchemas();
let url: string;

beforeEach(async () => {
  url = await schemas.create();
});

afterAll(() => schemas.drop());

const apps: Application[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function start(
  oracle: Record<string, unknown> = {},
  extra: Provider[] = [],
  options: DatabaseOptions = {},
): Promise<{ app: Application; db: Database; logs: LogRecord[] }> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({
        oracle: { url, max: 1, ...oracle },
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
    const query = sql`select * from ${sql.identifier('my table')} where ${filter} fetch first ${10} rows only`;

    expect(query.text).toBe(
      'select * from "my table" where owner = :1 and done = :2 fetch first :3 rows only',
    );
    expect(query.values).toEqual(['ada', false, 10]);
  });

  it('joins fragments', () => {
    const columns = sql.join(
      ['id', 'name'].map((name) => sql.identifier(name)),
    );
    const values = sql.join([sql`${1}`, sql`${'x'}`]);

    expect(sql`select ${columns} from t where (a, b) = (${values})`.text).toBe(
      'select "ID", "NAME" from t where (a, b) = (:1, :2)',
    );
  });
});

describe('Database', () => {
  it('queries with parameters, so values cannot inject SQL', async () => {
    const { db } = await start();
    await db.query(
      sql`create table items (id number(10) generated always as identity primary key, name varchar2(100) not null)`,
    );

    const evil = "x'); drop table items; --";
    const inserted = await db.one<{ id: number; name: string }>(
      sql`insert into items (name) values (${evil}) ${returning({ id: 'number', name: 'text' })}`,
    );

    expect(inserted).toEqual({ id: 1, name: evil });
    expect(await db.value(sql`select count(*) from items`)).toBe(1);
    expect(await db.many(sql`select name from items`)).toEqual([
      { name: evil },
    ]);
    await expect(db.query('select 1' as never)).rejects.toThrow(
      'must be sql`...` templates',
    );
  });

  it('expects at most one row from one(), and takes the first from first()', async () => {
    const { db } = await start();
    const twoRows = sql`select 1 as n union all select 2 as n`;

    await expect(db.one(twoRows)).rejects.toThrow(
      'Expected at most one row, got 2. Use first()',
    );
    await expect(db.value(twoRows)).rejects.toThrow('Expected at most one row');
    expect(await db.first(twoRows)).toEqual({ n: 1 });
    expect(await db.one(sql`select 1 as n where 1 = 0`)).toBeUndefined();
  });

  it('commits and rolls back transactions, for every service inside', async () => {
    const { app, db } = await start();
    await db.query(sql`create table items (name varchar2(100))`);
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
    await db.query(sql`create table items (name varchar2(100))`);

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

  it('commits an autonomous() query whatever the transaction does', async () => {
    const { db } = await start({ max: 2 });
    await db.query(sql`create table attempts (login varchar2(20))`);
    await expect(
      db.transaction(async () => {
        await db.autonomous(sql`insert into attempts values (${'ada'})`);
        await db.query(sql`insert into attempts values (${'undone'})`);
        throw new Error('undone');
      }),
    ).rejects.toThrow('undone');
    expect(await db.many(sql`select login from attempts`)).toEqual([
      { login: 'ada' },
    ]);
  });

  it('runs what afterCommit() was given once the transaction commits', async () => {
    const { db, logs } = await start();
    await db.query(sql`create table hooks (name varchar2(100))`);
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
    await db.query(sql`create table hooks (name varchar2(100))`);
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
    const numbers = sql`with n(i) as (select 1 union all select i + 1 as i from n where i < ${25}) select i from n`;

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
      /MISSING/,
    );
    await expect(db.stream(numbers, { batch: 0 }).next()).rejects.toThrow(
      'batch must be a whole number of 1 or more, not 0.',
    );
    await expect(db.value(sql`select 3`)).resolves.toBe(3);
  });

  it('goes on after a caught query error, which undoes that query alone', async () => {
    const { db } = await start();
    await db.query(sql`create table entries (id number(10) primary key)`);

    await db.transaction(async () => {
      await db.query(sql`insert into entries values (1)`);
      await expect(
        db.query(sql`insert into entries values (1)`),
      ).rejects.toMatchObject({ code: 'ORA-00001' });
      await db.query(sql`insert into entries values (2)`);
    });

    expect(await db.many(sql`select id from entries order by id`)).toEqual([
      { id: 1 },
      { id: 2 },
    ]);
  });

  it('refuses statements in a transaction that would commit it', async () => {
    const { db } = await start();
    await db.query(sql`create table items (name varchar2(100))`);

    await expect(
      db.transaction(async () => {
        await db.query(sql`insert into items values ('lost?')`);
        await db.query(sql`create table more (id number(10))`);
      }),
    ).rejects.toThrow('Oracle commits the transaction at a statement');
    expect(await db.value(sql`select count(*) from items`)).toBe(0);
  });

  it('refuses to write in a readOnly transaction', async () => {
    const { db } = await start();
    await db.query(sql`create table items (name varchar2(100))`);

    await expect(
      db.transaction(
        async () => db.query(sql`insert into items values ('a')`),
        { readOnly: true },
      ),
    ).rejects.toMatchObject({ code: 'ORA-01456' });
    await expect(
      db.transaction(async () => undefined, {
        readOnly: true,
        isolation: 'serializable',
      }),
    ).rejects.toThrow('takes no isolation');
  });

  it('finds names in the configured schema', async () => {
    const own = await start();
    await own.db.query(sql`create table items (name varchar2(100))`);

    const { db } = await start({
      url: provided('oracleUrl'),
      schema: new URL(url).username,
    });
    await db.query(sql`insert into items values ('from outside')`);

    expect(await own.db.many(sql`select name from items`)).toEqual([
      { name: 'from outside' },
    ]);
  });

  it('reads and returns every type as JavaScript has it', async () => {
    const { db } = await start();
    await db.query(
      sql`create table kinds (a number(10), b number(38), c clob, d blob, e boolean, f timestamp(3) with time zone, g json, h varchar2(20))`,
    );
    const values = {
      a: 7,
      b: String(2n ** 80n),
      c: 'long '.repeat(20_000),
      d: Buffer.from([1, 2, 3]),
      e: true,
      f: new Date('2026-12-25T10:00:00.123Z'),
      g: { nested: [1, 'two', null] },
      h: null,
    };

    const returned = await db.one(
      sql`insert into kinds values (${values.a}, ${values.b}, ${values.c}, ${values.d}, ${values.e}, ${values.f}, json(${JSON.stringify(values.g)}), ${values.h}) ${returning({ a: 'number', b: 'digits', c: 'longText', d: 'bytes', e: 'boolean', f: 'timestamp', g: 'json', h: 'text' })}`,
    );

    expect(returned).toEqual(values);
    expect(await db.one(sql`select * from kinds`)).toEqual(values);
    expect(await db.one(sql`select a as "camelCase" from kinds`)).toEqual({
      camelCase: 7,
    });
  });

  it('reads what a procedure sets, and the rows of its cursors', async () => {
    const { db } = await start();
    await db.query(sql`create table lines (price number(38), note clob)`);
    await db.query(
      sql`insert into lines values (${2n ** 70n}, 'big'), (3, 'small')`,
    );
    await db.query(sql`create procedure summarise(least in number, amount out number, listed out sys_refcursor) is
    begin
      select count(*) into amount from lines where price >= least;
      open listed for select price, note from lines order by price;
    end;`);

    expect(
      await db.one(
        sql`begin summarise(${1}, ${out('amount', 'number')}, ${out('listed', 'rows')}); end;`,
      ),
    ).toEqual({
      amount: 2,
      listed: [
        { price: '3', note: 'small' },
        { price: String(2n ** 70n), note: 'big' },
      ],
    });
  });

  it('refuses queries from work that outlives its transaction', async () => {
    const { db } = await start();
    await db.query(sql`create table items (name varchar2(100))`);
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
    await db.query(sql`create table items (name varchar2(100))`);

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
      'create table items (name varchar2(100));',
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
    expect(await db.value(sql`select count(*) from items`)).toBe(1);
  });

  it('runs migrations given in code, and knows their files as the same ones', async () => {
    const items = 'create table items (name varchar2(100));';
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

  it('runs module migrations with parameters, rows and down', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'migrations-'));
    directories.push(directory);
    writeFileSync(
      join(directory, '001_items.sql'),
      'create table items (name varchar2(100));',
    );
    writeFileSync(
      join(directory, '002_seed.mjs'),
      [
        'export async function up(db) {',
        "  await db.query({ text: 'insert into items values (:1), (:2)', values: ['a', 'b'] });",
        "  const [{ n }] = await db.query('select 1; select count(*) as n from items;');",
        "  await db.query({ text: 'insert into items values (:1)', values: [`count ${n}`] });",
        '}',
        'export async function down(db) {',
        "  await db.query({ text: 'delete from items where name like :1', values: ['%'] });",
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
    expect(await db.value(sql`select count(*) from items`)).toBe(0);
  });

  describe('transaction retries', () => {
    const conflict = sql`declare
      conflicted exception;
      pragma exception_init(conflicted, -8177);
    begin raise conflicted; end;`;

    it('runs the transaction again after a serialization failure', async () => {
      const { db, logs } = await start();
      await db.query(sql`create table items (name varchar2(100))`);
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
        { oracleCode: 8177, attempt: 1, retries: 2 },
        { oracleCode: 8177, attempt: 2, retries: 2 },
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
      ).rejects.toMatchObject({ code: 'ORA-08177' });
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
      ).rejects.toMatchObject({ code: 'ORA-00942' });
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
      ).rejects.toMatchObject({ code: 'ORA-08177' });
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
        '001_items.sql': 'create table items (name varchar2(100));',
      });
      const { app } = await start({ migrations: directory });
      await app.stop();

      writeFileSync(
        join(directory, '001_items.sql'),
        'create table items (name varchar2(100), extra number(10));',
      );
      await expect(start({ migrations: directory })).rejects.toThrow(
        'Migration 001_items.sql was changed after it was applied',
      );

      writeFileSync(
        join(directory, '001_items.sql'),
        'create table items (name varchar2(100));'.replaceAll('\n', '\r\n'),
      );
      await expect(start({ migrations: directory })).resolves.toBeDefined();
    });

    it('says what a failed migration had already committed', async () => {
      const directory = migrations({
        '001_items.sql':
          'create table items (name varchar2(100));\ninsert into missing_table values (1);',
      });

      await expect(start({ migrations: directory })).rejects.toMatchObject({
        message: 'Migration 001_items.sql failed.',
        cause: {
          message: expect.stringContaining(
            '"insert into missing_table values (1)" failed. Oracle commits at every statement that changes the schema, so the one before it stayed',
          ) as string,
        },
      });
    });

    it('runs PL/SQL blocks that end with a slash', async () => {
      const directory = migrations({
        '001_items.sql': `create table items (name varchar2(100));
create or replace trigger items_name before insert on items for each row
begin
  :new.name := upper(:new.name || ';');
end;
/
insert into items values ('a;b');
`,
      });

      const { db } = await start({ migrations: directory });
      expect(await db.value(sql`select name from items`)).toBe('A;B;');
    });

    it('migrates once, however many instances start at the same time', async () => {
      const directory = migrations({
        '001_items.sql':
          'create table items (name varchar2(100));\ninsert into items values (1);',
      });

      const started = await Promise.all(
        [1, 2, 3].map(() => start({ migrations: directory })),
      );

      expect(
        started.flatMap(({ logs }) =>
          logs.filter((record) => record.message === 'Applied migration'),
        ),
      ).toHaveLength(1);
    });

    it('limits queries to statementTimeout, but not migrations', async () => {
      const directory = migrations({
        '001_wait.sql': 'begin dbms_session.sleep(1.5); end;\n/\n',
      });

      const { db } = await start({
        migrations: directory,
        statementTimeout: '500ms',
      });

      await expect(
        db.query(sql`begin dbms_session.sleep(5); end;`),
      ).rejects.toThrow(/timeout|cancel/i);
      await expect(db.value(sql`select 1`)).resolves.toBe(1);
    });

    it('reports migration status without applying anything', async () => {
      const directory = migrations({});
      const { db } = await start({ migrations: directory });
      writeFileSync(
        join(directory, '001_items.sql'),
        'create table items (name varchar2(100));',
      );
      writeFileSync(
        join(directory, '002_more.sql'),
        'alter table items add (length number(10));',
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
        await db.value(sql`select count(*) from tessellation_migrations`),
      ).toBe(2);
    });

    it('lists and undoes migrations from the application', async () => {
      const directory = migrations({
        '001_items.mjs': `
          export const up = (db) => db.query('create table items (id number)');
          export const down = (db) => db.query('drop table items');`,
      });
      const { app } = await start({ migrations: directory });
      const write = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation(() => true);
      try {
        expect(await runCommand(app, ['rollback'])).toBe(0);
        expect(await runCommand(app, ['migrations'])).toBe(0);
        expect(write.mock.calls.join('')).toContain(
          'Rolled back 001_items.mjs\n',
        );
        expect(write.mock.calls.join('')).toContain(
          'oracle\n  pending  001_items.mjs\n',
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
          'Starting the application will change oracle with these migrations: 001_items.sql.',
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
          oracle: {
            url: 'oracle://app:app@127.0.0.1:1/missing',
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

  it('stops at once while another instance is migrating', async () => {
    const begun = Promise.withResolvers<undefined>();
    const finish = Promise.withResolvers<undefined>();
    const migrations = {
      '001_slow.ts': {
        up: async () => {
          begun.resolve(undefined);
          await finish.promise;
        },
      },
    };
    const messages: string[] = [];
    const instance = (): Application => {
      const app = createApplication({
        providers: [
          provideConfigValues({ oracle: { url } }),
          provide(LOG_SINK, {
            useValue: { write: ({ message }) => messages.push(message) },
          }),
          provideDatabase({ migrations }),
        ],
      });
      apps.push(app);
      return app;
    };
    const migrating = instance();
    const first = migrating.start();
    await begun.promise;
    const waiting = instance();
    const second = waiting.start();
    await vi.waitFor(() => {
      expect(messages).toContain(
        'Waiting for another instance to finish migrating',
      );
    });
    const stoppedAt = performance.now();
    const [start] = await Promise.allSettled([second, waiting.stop()]);

    expect(start).toMatchObject({ reason: { name: 'ApplicationStateError' } });
    expect(performance.now() - stoppedAt).toBeLessThan(1000);
    finish.resolve(undefined);
    await first;
    expect(await migrating.injector.get(Database).migrationStatus()).toEqual([
      expect.objectContaining({ name: '001_slow.ts', state: 'applied' }),
    ]);
  });

  it('fails to start clearly when the database is unreachable', async () => {
    await expect(
      start({
        url: 'oracle://app:app@127.0.0.1:1/missing',
        connectionTimeout: '500ms',
        connectAttempts: 2,
      }),
    ).rejects.toThrow('Could not connect to Oracle Database.');
  });

  it('runs a database defined by name, configured under its own section', async () => {
    const Reporting = defineDatabase('reporting');
    const app = createApplication({
      providers: [
        provideConfigValues({
          reporting: { url, max: 1 },
        }),
        provideMetrics({ processMetrics: false }),
        provideDatabase(Reporting),
      ],
    });
    apps.push(app);
    await app.start();
    const reporting = app.injector.get(Reporting);

    expect(reporting).toBeInstanceOf(OracleDatabase);
    expect(reporting.name).toBe('reporting');
    expect(await reporting.value(sql`select ${2}`)).toBe(2);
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

    await db.value(sql`select ${1}`);

    const readiness = await app.injector.get(HealthService).readiness();
    expect(readiness.checks['oracle'].status).toBe('up');
    const metrics = await app.injector.get(MetricsRegistry).render();
    expect(metrics).toContain(
      'db_query_duration_seconds_count{database="oracle",operation="SELECT",outcome="success"} 1',
    );
    expect(metrics).toMatch(
      /db_pool_connections\{database="oracle",state="idle"\} 1/,
    );
    expect(spans[0]).toMatchObject({
      name: 'db SELECT',
      kind: 'client',
      attributes: {
        'db.system': 'oracle',
        'db.query.text': 'select :1',
      },
    });
    expect(
      logs.find((record) => record.message === 'Slow query')?.fields,
    ).toMatchObject({
      operation: 'SELECT',
      query: 'select :1',
    });
  });
});
