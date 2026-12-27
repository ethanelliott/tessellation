import type { ReferentialAction, SqlQuery } from '@tessellation/orm';
import {
  type CheckSchema,
  type ColumnSchema,
  constraintName,
  type DatabaseSchema,
  type Executor,
  type ForeignKeySchema,
  type IndexSchema,
  isManagedCheck,
  type TableSchema,
  type ViewSchema,
} from '@tessellation/orm/dialect';

import { sql } from '../sql.js';
import { isIdentity } from './columns.js';
import { handWrittenIn } from './hand-written.js';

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
  { name: table, definition }: { name: string; definition: string },
): Promise<{ columns: ColumnSchema[]; primaryKey: string[] }> {
  const info = await rows(
    executor,
    sql`select name, type, "notnull", dflt_value, pk from pragma_table_xinfo(${table}) where hidden <> 1 order by cid`,
  );
  const generated = generatedIn(definition);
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
      ...generated.get(name),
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
    sql`select l.name, l."unique", s.sql from pragma_index_list(${table}) l
      join sqlite_schema s on s.type = 'index' and s.name = l.name
      where l.origin = 'c' order by l.name`,
  );
  const indexes = await Promise.all(
    list.map(async (row): Promise<IndexSchema | undefined> => {
      const name = text(row['name']);
      const columns = await rows(
        executor,
        sql`select name, "desc" from pragma_index_xinfo(${name}) where key = 1 order by seqno`,
      );
      if (columns.some((column) => column['name'] === null)) {
        return undefined;
      }
      return {
        name,
        unique: Number(row['unique']) === 1,
        columns: columns.map((column) => text(column['name'])),
        descending: columns
          .filter((column) => Number(column['desc']) === 1)
          .map((column) => text(column['name'])),
        method: undefined,
        predicate: predicateOf(text(row['sql'])),
      };
    }),
  );
  return indexes.filter((index) => index !== undefined);
}

function predicateOf(statement: string): string | undefined {
  return /\)\s+where\s+([\s\S]+)$/i.exec(statement)?.[1]?.trim();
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

function generatedIn(
  definition: string,
): Map<string, Pick<ColumnSchema, 'generated'>> {
  const columns = definition.matchAll(
    /"((?:[^"]|"")+)"\s+\w+\s+(?:constraint\s+"generated_([0-9a-f]{8})"\s+)?generated\s+always\s+as\s*\(/gi,
  );
  return new Map(
    [...columns].map((match) => [
      match[1].replaceAll('""', '"'),
      {
        generated: {
          expression: enclosed(definition.slice(match.index + match[0].length)),
          hash: match.at(2),
        },
      },
    ]),
  );
}

function checksIn(definition: string): CheckSchema[] {
  const constraints = definition.matchAll(
    /constraint\s+"((?:[^"]|"")+)"\s+check\s*\(/gi,
  );
  return [...constraints]
    .map((match) => ({
      name: match[1].replaceAll('""', '"'),
      condition: enclosed(definition.slice(match.index + match[0].length)),
    }))
    .filter(({ name }) => isManagedCheck(name));
}

function enclosed(text: string): string {
  let depth = 1;
  for (const token of text.matchAll(/'(?:[^']|'')*'|"(?:[^"]|"")*"|[()]/g)) {
    if (token[0] === '(') {
      depth += 1;
    } else if (token[0] === ')') {
      depth -= 1;
    }
    if (depth === 0) {
      return text.slice(0, token.index);
    }
  }
  return text;
}

async function createdFor(
  executor: Executor<SqlQuery>,
  table: string,
): Promise<string[]> {
  const list = await rows(
    executor,
    sql`select s.sql from sqlite_schema s
      where s.tbl_name = ${table} and s.sql is not null and (s.type = 'trigger' or (
        s.type = 'index' and exists (
          select 1 from pragma_index_xinfo(s.name) where key = 1 and name is null
        )
      )) order by s.rowid`,
  );
  return list.map((row) => text(row['sql']));
}

async function describeTable(
  executor: Executor<SqlQuery>,
  { name, definition }: { name: string; definition: string },
): Promise<TableSchema> {
  const { columns, primaryKey } = await columnsOf(executor, {
    name,
    definition,
  });
  return {
    name,
    columns,
    primaryKey,
    indexes: await indexesOf(executor, name),
    foreignKeys: await foreignKeysOf(executor, name),
    checks: checksIn(definition),
    handWritten: {
      ...handWrittenIn(definition),
      statements: await createdFor(executor, name),
    },
  };
}

async function viewsOf(executor: Executor<SqlQuery>): Promise<ViewSchema[]> {
  const list = await rows(
    executor,
    sql`select name, sql from sqlite_schema where type = 'view' order by rowid`,
  );
  return list.flatMap((row): ViewSchema[] => {
    const marked = /\/\* tessellation:view:([0-9a-f]{8}) \*\/([\s\S]+)$/.exec(
      text(row['sql']),
    );
    return marked === null
      ? []
      : [
          {
            name: text(row['name']),
            hash: marked[1],
            query: marked[2].trim(),
            materialized: false,
            indexes: [],
          },
        ];
  });
}

/** The database's tables and views, as it has them. */
export async function introspect(
  executor: Executor<SqlQuery>,
): Promise<DatabaseSchema> {
  const names = await rows(
    executor,
    sql`select name, sql from sqlite_schema where type = 'table' and substr(name, 1, 7) <> 'sqlite_' order by name`,
  );
  const tables: TableSchema[] = [];
  for (const row of names) {
    tables.push(
      await describeTable(executor, {
        name: text(row['name']),
        definition: text(row['sql']),
      }),
    );
  }
  return { tables, views: await viewsOf(executor) };
}
