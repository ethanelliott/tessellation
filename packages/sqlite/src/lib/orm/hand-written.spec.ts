import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { id, integer, table, text } from '@tessellation/orm';
import { generateMigration } from '@tessellation/orm/dialect';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sqliteMigrator } from '../migrations.js';
import { handWrittenIn } from './hand-written.js';
import { sqliteSchema } from './schema-dialect.js';
import { migratedSchema, quiet } from './scratch.js';

const FIRST = `
create table audit (what text);
create table "accounts" (
  "id" integer not null primary key autoincrement,
  -- one account, for each address
  "email" text not null collate nocase unique,
  "balance" integer not null constraint "in ""credit""" check (balance >= 0 and ',)' <> ''),
  "old" text check (old <> 'x'),
  "note" text,
  unique (note, balance) on conflict ignore
) strict;
create trigger accounts_audit after update on accounts begin
  insert into audit values ('changed ' || new.id);
end;
create unique index accounts_note on accounts (lower(note));
`;

const accounts = table('accounts', {
  id: id(),
  email: text(),
  balance: integer(),
  note: text().default(''),
});

let directory: string;
let db: DatabaseSync;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orm-hand-written-'));
  writeFileSync(join(directory, '0001_first.sql'), FIRST);
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true });
});

afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

function add(email: string, balance: number, note: string): unknown {
  return db
    .prepare(
      'insert into accounts (email, balance, note) values (?, ?, ?) returning id',
    )
    .get(email, balance, note);
}

function expectRules(): void {
  expect(() => add('dee@x', -1, 'a')).toThrow('in "credit"');
  expect(() => add('ADA@x', 1, 'b')).toThrow('accounts.email');
  expect(() => add('dee@x', 1, 'ONE')).toThrow('accounts_note');
  db.exec('delete from audit; update accounts set balance = 9 where id = 1');
  expect(db.prepare('select what from audit').all()).toEqual([
    { what: 'changed 1' },
  ]);
}

describe('rebuilding a table', () => {
  it('keeps what a migration written by hand gave it, there and back', async () => {
    const migrator = sqliteMigrator(db, quiet);
    await migrator.migrate(directory);
    add('ada@x', 1, 'one');
    add('bo@x', 2, 'two');
    add('cy@x', 3, 'three');
    db.exec('delete from accounts where id = 3');
    const generated = await generateMigration({
      tables: [accounts],
      current: await migratedSchema(directory),
      dialect: sqliteSchema,
      directory,
      name: 'note required',
    });
    expect(generated?.warnings).toContainEqual(
      expect.stringContaining('accounts keeps the constraints'),
    );

    await migrator.migrate(directory);
    expectRules();
    expect(add('eve@x', 1, 'three')).toEqual({ id: 4 });

    await migrator.rollback(directory, 1);
    expectRules();
    expect(add('flo@x', 1, 'four')).toEqual({ id: 5 });
  });

  it('reads constraints however they are written', () => {
    expect(
      handWrittenIn(
        'CREATE TABLE t (a text /* , unique */ UNIQUE ON CONFLICT REPLACE, [b c] text COLLATE "NOCASE", `d` int CONSTRAINT "t_d_0a1b2c3d_check" CHECK (d > 0), check(a <> \'(\')) WITHOUT ROWID',
      ),
    ).toEqual({
      constraints: [
        { column: 'a', definition: 'unique ("a") on conflict REPLACE' },
        { column: undefined, definition: "check (a <> '(')" },
      ],
      collations: new Map([['b c', '"NOCASE"']]),
      options: 'WITHOUT ROWID',
    });
  });
});
