import type { SqlQuery } from '@tessellation/orm';
import type { UpsertQuery, WriteDialect } from '@tessellation/orm/dialect';

import { quoteText } from '../names.js';
import { returningInto, sql } from '../sql.js';
import { valueKind } from './kinds.js';

function hasConflict({ columns, conflict }: UpsertQuery<SqlQuery>): boolean {
  const given = new Set(columns.map(({ name }) => name.text));
  return conflict.every((name) => given.has(name.text));
}

function matching(row: UpsertQuery<SqlQuery>): SqlQuery {
  const { table, conflict, setsConflict } = row;
  const same = (rows: SqlQuery): SqlQuery =>
    sql.join(
      conflict.map((name) => sql`${rows}.${name} = excluded.${name}`),
      sql` and `,
    );
  return setsConflict
    ? sql`${table}.rowid = (select stored.rowid from ${table} stored where ${same(sql`stored`)})`
    : same(table);
}

function upsert(row: UpsertQuery<SqlQuery>): SqlQuery {
  const { table, columns, assignments, condition } = row;
  const given = columns.map(({ name, value }) => sql`${value} ${name}`);
  const names = columns.map(({ name }) => name);
  if (!hasConflict(row)) {
    return sql`insert into ${table} (${sql.join(names)}) values (${sql.join(columns.map(({ value }) => value))})`;
  }
  const where =
    condition === undefined ? sql.unsafe('') : sql` where ${condition}`;
  return sql`merge into ${table} using (select ${sql.join(given)}) excluded on (${matching(row)})
    when matched then update set ${sql.join(assignments)}${where}
    when not matched then insert (${sql.join(names)}) values (${sql.join(names.map((name) => sql`excluded.${name}`))})`;
}

export const oracleWrites: WriteDialect<SqlQuery> = {
  insertDefaults: (table, column) =>
    sql`insert into ${table} (${column}) values (default)`,
  upsert,
  returning: (query, columns) =>
    sql`${query} ${returningInto(
      columns.map(({ name, identifier, config }) => ({
        name,
        identifier,
        kind: valueKind(config),
      })),
    )}`,
  refresh: (view) =>
    sql`begin dbms_mview.refresh(${sql.unsafe(quoteText(view.text))}, '?', atomic_refresh => true); end;`,
};
