import type { ReferentialAction, SqlQuery } from '@tessellation/orm';
import {
  type CheckSchema,
  type ColumnSchema,
  type DatabaseSchema,
  type Executor,
  type ForeignKeySchema,
  type IndexSchema,
  isManagedCheck,
  type TableSchema,
  type ViewSchema,
} from '@tessellation/orm/dialect';

import { sql } from '../sql.js';
import { canonicalJson, quoteText } from './columns.js';

type Rows = readonly Record<string, unknown>[];

const ACTIONS: Readonly<Record<string, ReferentialAction>> = {
  a: 'no action',
  c: 'cascade',
  n: 'set null',
  r: 'restrict',
};

const NUMERIC_CAST =
  /^'(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)'::(?:integer|bigint|smallint|double precision|real|numeric)$/;

const TRAILING_CASTS = /(?:::[a-z][a-z0-9_ ]*(?:\[\])?)+$/;

export function normalizeDefault(
  expression: string | null,
  type: string,
): string | undefined {
  if (expression === null) {
    return undefined;
  }
  const number = NUMERIC_CAST.exec(expression)?.[1];
  if (number !== undefined) {
    return number;
  }
  const stripped = expression.replace(TRAILING_CASTS, '');
  if (type === 'jsonb' && stripped.startsWith("'") && stripped.endsWith("'")) {
    const text = stripped.slice(1, -1).replaceAll("''", "'");
    return quoteText(canonicalJson(JSON.parse(text)));
  }
  return stripped;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : String(value);
}

function grouped<T>(
  rows: Rows,
  read: (row: Record<string, unknown>) => T,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const table = text(row['table']);
    groups.set(table, [...(groups.get(table) ?? []), read(row)]);
  }
  return groups;
}

function readColumn(row: Record<string, unknown>): ColumnSchema {
  const type = text(row['type']);
  const expression = typeof row['default'] === 'string' ? row['default'] : null;
  const generated = row['generated'] === true && expression !== null;
  return {
    name: text(row['name']),
    type,
    nullable: row['nullable'] === true,
    default: generated ? undefined : normalizeDefault(expression, type),
    identity: row['identity'] === true,
    ...(generated
      ? { generated: { expression, hash: generatedHash(row['comment']) } }
      : {}),
  };
}

function generatedHash(comment: unknown): string | undefined {
  return typeof comment === 'string'
    ? /^tessellation:generated:([0-9a-f]{8})$/.exec(comment)?.[1]
    : undefined;
}

function readIndex(row: Record<string, unknown>): IndexSchema {
  const method = text(row['method']);
  const { predicate, expression, operators } = row;
  return {
    name: text(row['name']),
    columns: strings(row['columns']),
    unique: row['unique'] === true,
    descending: strings(row['descending']),
    method: method === 'btree' ? undefined : method,
    predicate: typeof predicate === 'string' ? predicate : undefined,
    ...(typeof expression === 'string' ? { expression } : {}),
    ...(typeof operators === 'string' ? { operators } : {}),
  };
}

function readForeignKey(row: Record<string, unknown>): ForeignKeySchema {
  return {
    name: text(row['name']),
    columns: strings(row['columns']),
    table: text(row['references_table']),
    references: strings(row['references']),
    onDelete: ACTIONS[text(row['on_delete'])] ?? 'no action',
  };
}

function readView(
  row: Record<string, unknown>,
  indexes: ReadonlyMap<string, IndexSchema[]>,
): ViewSchema[] {
  const name = text(row['name']);
  const hash = /^tessellation:view:([0-9a-f]{8})$/.exec(
    text(row['comment']),
  )?.[1];
  return hash === undefined
    ? []
    : [
        {
          name,
          hash,
          query: text(row['query']).replace(/;$/, '').trim(),
          materialized: row['materialized'] === true,
          indexes: indexes.get(name) ?? [],
        },
      ];
}

function readCheck(row: Record<string, unknown>): CheckSchema {
  return { name: text(row['name']), condition: text(row['condition']) };
}

function columnsQuery(schema: string | undefined): SqlQuery {
  return sql`select c.relname as "table", a.attname as name, format_type(a.atttypid, a.atttypmod) as type,
      not a.attnotnull as nullable, pg_get_expr(d.adbin, d.adrelid) as "default", a.attidentity <> '' as identity,
      a.attgenerated <> '' as generated, col_description(c.oid, a.attnum) as comment
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where n.nspname = coalesce(${schema ?? null}::text, current_schema())
      and c.relkind in ('r', 'p') and a.attnum > 0 and not a.attisdropped
    order by c.relname, a.attnum`;
}

function viewsQuery(schema: string | undefined): SqlQuery {
  return sql`select c.relname as name, c.relkind = 'm' as materialized,
      pg_get_viewdef(c.oid) as query, obj_description(c.oid, 'pg_class') as comment
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = coalesce(${schema ?? null}::text, current_schema()) and c.relkind in ('v', 'm')
    order by c.oid`;
}

function constraintsQuery(schema: string | undefined): SqlQuery {
  return sql`select c.relname as "table", con.conname as name, con.contype as type,
      array(select a.attname::text from unnest(con.conkey) with ordinality k(attnum, position)
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.attnum order by k.position) as columns,
      f.relname as references_table,
      array(select a.attname::text from unnest(con.confkey) with ordinality k(attnum, position)
        join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.attnum order by k.position) as "references",
      con.confdeltype as on_delete, pg_get_expr(con.conbin, con.conrelid) as condition
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_class f on f.oid = con.confrelid
    where n.nspname = coalesce(${schema ?? null}::text, current_schema()) and con.contype in ('p', 'f', 'c')
    order by c.relname, con.conname`;
}

function indexesQuery(schema: string | undefined): SqlQuery {
  return sql`select t.relname as "table", i.relname as name, x.indisunique as "unique", m.amname as method,
      pg_get_expr(x.indpred, x.indrelid) as predicate, pg_get_expr(x.indexprs, x.indrelid) as expression,
      case when m.amname = 'hnsw' then (select o.opcname::text from pg_opclass o where o.oid = x.indclass[0]) end as operators,
      array(select a.attname::text from unnest(x.indkey::int2[]) with ordinality k(attnum, position)
        join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k.attnum order by k.position) as columns,
      array(select a.attname::text from unnest(x.indkey::int2[], x.indoption::int2[]) with ordinality k(attnum, option, position)
        join pg_attribute a on a.attrelid = x.indrelid and a.attnum = k.attnum
        where k.option & 1 = 1 order by k.position) as descending
    from pg_index x
    join pg_class i on i.oid = x.indexrelid
    join pg_class t on t.oid = x.indrelid
    join pg_am m on m.oid = i.relam
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = coalesce(${schema ?? null}::text, current_schema())
      and not x.indisprimary and (x.indexprs is null or i.relname ~ '_[0-9a-f]{8}_search$')
    order by t.relname, i.relname`;
}

/** The tables of `schema`, or of the current schema, as the database has them. */
export async function introspect(
  executor: Executor<SqlQuery>,
  schema?: string,
): Promise<DatabaseSchema> {
  const columns = await executor.query(columnsQuery(schema));
  const constraints = await executor.query(constraintsQuery(schema));
  const indexes = await executor.query(indexesQuery(schema));
  const byTable = grouped(columns.rows, readColumn);
  const primaryKeys = grouped(
    constraints.rows.filter((row) => row['type'] === 'p'),
    (row) => strings(row['columns']),
  );
  const foreignKeys = grouped(
    constraints.rows.filter((row) => row['type'] === 'f'),
    readForeignKey,
  );
  const checks = grouped(
    constraints.rows.filter(
      (row) => row['type'] === 'c' && isManagedCheck(text(row['name'])),
    ),
    readCheck,
  );
  const indexesByTable = grouped(indexes.rows, readIndex);
  const tables = [...byTable].map(([name, tableColumns]): TableSchema => ({
    name,
    columns: tableColumns,
    primaryKey: primaryKeys.get(name)?.at(0) ?? [],
    indexes: indexesByTable.get(name) ?? [],
    foreignKeys: foreignKeys.get(name) ?? [],
    checks: checks.get(name) ?? [],
  }));
  const views = await executor.query(viewsQuery(schema));
  return {
    tables,
    views: views.rows.flatMap((row) => readView(row, indexesByTable)),
  };
}
