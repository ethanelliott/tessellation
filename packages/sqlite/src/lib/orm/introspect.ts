import {
  type ColumnSchema,
  constraintName,
  type DatabaseSchema,
  type Executor,
  type ForeignKeySchema,
  type IndexSchema,
  type ReferentialAction,
  type TableSchema,
} from '@tessellation/orm';

import { sql, type SqlQuery } from '../sql.js';
import { isIdentity } from './columns.js';

type Row = Readonly<Record<string, unknown>>;

function text(value: unknown): string {
  return typeof value === 'string' ? value : String(value);
}

async function rows(
  executor: Executor<SqlQuery>,
  query: SqlQuery,
): Promise<readonly Row[]> {
  return (await executor.query(query)).rows;
}

async function columnsOf(
  executor: Executor<SqlQuery>,
  table: string,
): Promise<{ columns: ColumnSchema[]; primaryKey: string[] }> {
  const info = await rows(
    executor,
    sql`select name, type, "notnull", dflt_value, pk from pragma_table_info(${table}) order by cid`,
  );
  const primaryKey = info
    .filter((row) => Number(row['pk']) > 0)
    .sort((a, b) => Number(a['pk']) - Number(b['pk']))
    .map((row) => text(row['name']));
  const columns = info.map((row): ColumnSchema => {
    const name = text(row['name']);
    const type = text(row['type']).toLowerCase();
    const identity = isIdentity(type, name, primaryKey);
    return {
      name,
      type,
      nullable:
        !identity && !primaryKey.includes(name) && Number(row['notnull']) === 0,
      default: row['dflt_value'] === null ? undefined : text(row['dflt_value']),
      identity,
    };
  });
  return { columns, primaryKey };
}

async function indexesOf(
  executor: Executor<SqlQuery>,
  table: string,
): Promise<IndexSchema[]> {
  const list = await rows(
    executor,
    sql`select name, "unique" from pragma_index_list(${table}) where origin = 'c' and partial = 0 order by name`,
  );
  return Promise.all(
    list.map(async (row): Promise<IndexSchema> => {
      const name = text(row['name']);
      const columns = await rows(
        executor,
        sql`select name from pragma_index_info(${name}) order by seqno`,
      );
      return {
        name,
        unique: Number(row['unique']) === 1,
        columns: columns.map((column) => text(column['name'])),
      };
    }),
  );
}

async function foreignKeysOf(
  executor: Executor<SqlQuery>,
  table: string,
): Promise<ForeignKeySchema[]> {
  const list = await rows(
    executor,
    sql`select id, "table", "from", "to", on_delete from pragma_foreign_key_list(${table}) order by id, seq`,
  );
  const byId = new Map<number, Row[]>();
  for (const row of list) {
    const id = Number(row['id']);
    byId.set(id, [...(byId.get(id) ?? []), row]);
  }
  return [...byId.values()].map((parts): ForeignKeySchema => {
    const columns = parts.map((part) => text(part['from']));
    return {
      name: constraintName([table, ...columns], 'fkey'),
      columns,
      table: text(parts[0]?.['table']),
      references: parts.map((part) => text(part['to'])),
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- sqlite reports one of the referential actions, in capitals.
      onDelete: text(
        parts[0]?.['on_delete'],
      ).toLowerCase() as ReferentialAction,
    };
  });
}

async function describeTable(
  executor: Executor<SqlQuery>,
  name: string,
): Promise<TableSchema> {
  const { columns, primaryKey } = await columnsOf(executor, name);
  return {
    name,
    columns,
    primaryKey,
    indexes: await indexesOf(executor, name),
    foreignKeys: await foreignKeysOf(executor, name),
  };
}

/** The database's tables, as it has them. */
export async function introspect(
  executor: Executor<SqlQuery>,
): Promise<DatabaseSchema> {
  const names = await rows(
    executor,
    sql`select name from sqlite_schema where type = 'table' and substr(name, 1, 7) <> 'sqlite_' order by name`,
  );
  const tables: TableSchema[] = [];
  for (const row of names) {
    tables.push(await describeTable(executor, text(row['name'])));
  }
  return { tables };
}
