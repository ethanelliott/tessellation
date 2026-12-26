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

import { nameOf } from '../names.js';
import { sql } from '../sql.js';

type AnyRow = Readonly<Record<string, unknown>>;

const CURRENT_SCHEMA = sql`select sys_context('userenv', 'current_schema') as name from dual`;

function tablesOf(owner: string): SqlQuery {
  return sql`(
  select table_name from all_tables
  where owner = ${owner} and dropped = 'NO' and secondary = 'N'
    and nested = 'NO' and table_name not like 'VECTOR$%'
)`;
}

function columnsOf(owner: string): SqlQuery {
  return sql`select c.table_name as "table", c.column_name as name, c.data_type as type,
    c.char_length as length, c.char_used, c.data_precision as "precision", c.data_scale as scale,
    c.vector_info, c.nullable, c.data_default_vc as "default", c.identity_column as identity,
    c.virtual_column as generated, m.comments
  from all_tab_cols c
  left join all_col_comments m on m.owner = c.owner and m.table_name = c.table_name
    and m.column_name = c.column_name
  where c.owner = ${owner} and c.user_generated = 'YES' and c.table_name in ${tablesOf(owner)}
  order by c.table_name, c.column_id`;
}

function constraintsOf(owner: string): SqlQuery {
  return sql`select c.table_name as "table", c.constraint_name as name, c.constraint_type as type,
    c.search_condition_vc as condition, c.delete_rule, r.table_name as references_table,
    (select json_arrayagg(k.column_name order by k.position) from all_cons_columns k
      where k.owner = c.owner and k.constraint_name = c.constraint_name) as columns,
    (select json_arrayagg(k.column_name order by k.position) from all_cons_columns k
      where k.owner = r.owner and k.constraint_name = r.constraint_name) as references
  from all_constraints c
  left join all_constraints r on r.owner = c.r_owner and r.constraint_name = c.r_constraint_name
  where c.owner = ${owner} and c.constraint_type in ('P', 'R', 'C') and c.table_name in ${tablesOf(owner)}
  order by c.table_name, c.constraint_name`;
}

function indexesOf(owner: string): SqlQuery {
  return sql`select i.table_name as "table", i.index_name as name, i.uniqueness,
    c.column_name, c.descend, e.column_expression as expression
  from all_indexes i
  join all_ind_columns c on c.index_owner = i.owner and c.index_name = i.index_name
  left join all_ind_expressions e on e.index_owner = c.index_owner
    and e.index_name = c.index_name and e.column_position = c.column_position
  where i.table_owner = ${owner} and i.index_type in ('NORMAL', 'FUNCTION-BASED NORMAL')
    and i.table_name in ${tablesOf(owner)}
    and not exists (
      select 1 from all_constraints k where k.owner = i.table_owner
        and k.constraint_type = 'P' and k.index_name = i.index_name
    )
  order by i.table_name, i.index_name, c.column_position`;
}

function viewsOf(owner: string): SqlQuery {
  return sql`select o.object_id as id, o.object_name as name, v.text_vc as query, m.comments
  from all_objects o
  join all_views v on v.owner = o.owner and v.view_name = o.object_name
  join all_tab_comments m on m.owner = o.owner and m.table_name = o.object_name
  where o.owner = ${owner} and o.object_type = 'VIEW'`;
}

function materializedViewsOf(owner: string): SqlQuery {
  return sql`select o.object_id as id, o.object_name as name, v.query, m.comments
  from all_objects o
  join all_mviews v on v.owner = o.owner and v.mview_name = o.object_name
  join all_mview_comments m on m.owner = o.owner and m.mview_name = o.object_name
  where o.owner = ${owner} and o.object_type = 'MATERIALIZED VIEW'`;
}

export async function introspect(
  executor: Pick<Executor<SqlQuery>, 'query'>,
): Promise<DatabaseSchema> {
  const schema = await executor.query(CURRENT_SCHEMA);
  const owner = text(schema.rows[0]?.['name']);
  const columns = await executor.query(columnsOf(owner));
  const constraints = await executor.query(constraintsOf(owner));
  const indexes = readIndexes((await executor.query(indexesOf(owner))).rows);
  const plain = await executor.query(viewsOf(owner));
  const kept = await executor.query(materializedViewsOf(owner));
  const views = [
    ...plain.rows.map((row) => ({ row, materialized: false })),
    ...kept.rows.map((row) => ({ row, materialized: true })),
  ]
    .sort((a, b) => Number(a.row['id']) - Number(b.row['id']))
    .flatMap((view) => readView(view, indexes));
  const materialized = new Set(
    views.filter((view) => view.materialized).map(({ name }) => name),
  );
  const primaryKeys = ofType(constraints.rows, 'P', (row) =>
    names(row['columns']),
  );
  const foreignKeys = ofType(constraints.rows, 'R', readForeignKey);
  const checks = ofType(
    constraints.rows.filter((row) => isManagedCheck(name(row['name']))),
    'C',
    readCheck,
  );
  return {
    views,
    tables: [...grouped(columns.rows, readColumn)]
      .filter(([table]) => !materialized.has(table))
      .map(([table, tableColumns]): TableSchema => ({
        name: table,
        columns: tableColumns,
        primaryKey: primaryKeys.get(table)?.at(0) ?? [],
        indexes: indexes.get(table) ?? [],
        foreignKeys: foreignKeys.get(table) ?? [],
        checks: checks.get(table) ?? [],
      })),
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : String(value);
}

function name(value: unknown): string {
  return nameOf(text(value));
}

function names(value: unknown): string[] {
  const list: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  return Array.isArray(list) ? list.map(name) : [];
}

function grouped<T>(
  rows: readonly AnyRow[],
  read: (row: AnyRow) => T,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const table = name(row['table']);
    const group = groups.get(table) ?? [];
    group.push(read(row));
    groups.set(table, group);
  }
  return groups;
}

function ofType<T>(
  rows: readonly AnyRow[],
  type: string,
  read: (row: AnyRow) => T,
): Map<string, T[]> {
  return grouped(
    rows.filter((row) => row['type'] === type),
    read,
  );
}

function readColumn(row: AnyRow): ColumnSchema {
  const expression =
    typeof row['default'] === 'string' ? row['default'].trim() : 'null';
  const identity = row['identity'] === 'YES';
  const generated = row['generated'] === 'YES';
  const plain = identity || generated || /^null$/i.test(expression);
  return {
    name: name(row['name']),
    type: readType(row),
    nullable: row['nullable'] === 'Y',
    default: plain ? undefined : expression,
    identity,
    ...(generated
      ? { generated: { expression, hash: hashIn('generated', row) } }
      : {}),
  };
}

function hashIn(kind: string, row: AnyRow): string | undefined {
  const comment = text(row['comments']);
  return new RegExp(`^tessellation:${kind}:([0-9a-f]{8})$`).exec(comment)?.[1];
}

function readType(row: AnyRow): string {
  const type = text(row['type']).toLowerCase();
  switch (type) {
    case 'number':
      return numberType(row);
    case 'varchar2':
    case 'char':
      return `${type}(${text(row['length'])}${row['char_used'] === 'C' ? ' char' : ''})`;
    case 'vector':
      return text(row['vector_info'])
        .toLowerCase()
        .replace(/,dense\)$/, ')');
    default:
      return type;
  }
}

function numberType(row: AnyRow): string {
  const { precision, scale } = row;
  if (typeof precision !== 'number') {
    return 'number';
  }
  return scale === 0
    ? `number(${precision})`
    : `number(${precision},${text(scale)})`;
}

function readForeignKey(row: AnyRow): ForeignKeySchema {
  return {
    name: name(row['name']),
    columns: names(row['columns']),
    table: name(row['references_table']),
    references: names(row['references']),
    onDelete: actionOf(text(row['delete_rule'])),
  };
}

function actionOf(rule: string): ReferentialAction {
  switch (rule) {
    case 'CASCADE':
      return 'cascade';
    case 'SET NULL':
      return 'set null';
    default:
      return 'no action';
  }
}

function readCheck(row: AnyRow): CheckSchema {
  return { name: name(row['name']), condition: text(row['condition']) };
}

interface IndexParts {
  readonly table: string;
  readonly rows: AnyRow[];
}

function readIndexes(rows: readonly AnyRow[]): Map<string, IndexSchema[]> {
  const byName = new Map<string, IndexParts>();
  for (const row of rows) {
    const key = name(row['name']);
    const found = byName.get(key) ?? { table: name(row['table']), rows: [] };
    found.rows.push(row);
    byName.set(key, found);
  }
  const byTable = new Map<string, IndexSchema[]>();
  for (const [index, { table, rows: parts }] of byName) {
    byTable.set(table, [
      ...(byTable.get(table) ?? []),
      readIndex(index, parts),
    ]);
  }
  return byTable;
}

function readIndex(index: string, parts: readonly AnyRow[]): IndexSchema {
  const columns = parts.map(readIndexPart);
  const predicate = columns.find((part) => part.predicate !== undefined);
  return {
    name: index,
    columns: columns.map((part) => part.column),
    unique: parts[0]?.['uniqueness'] === 'UNIQUE',
    descending: columns
      .filter((part) => part.descending)
      .map((part) => part.column),
    method: undefined,
    predicate: predicate?.predicate,
  };
}

interface IndexPart {
  readonly column: string;
  readonly descending: boolean;
  readonly predicate: string | undefined;
}

function readIndexPart(row: AnyRow): IndexPart {
  const expression = row['expression'];
  const descending = row['descend'] === 'DESC';
  const column = text(row['column_name']);
  if (typeof expression !== 'string' || !/^SYS_NC\d+\$$/.test(column)) {
    return { column: nameOf(column), descending, predicate: undefined };
  }
  const plain = /^"([^"]+)"$/.exec(expression)?.[1];
  if (plain !== undefined) {
    return { column: nameOf(plain), descending, predicate: undefined };
  }
  const [, predicate = expression, only = expression] =
    /^CASE\s+WHEN (.+) THEN "([^"]+)" END\s*$/is.exec(expression) ?? [];
  return { column: nameOf(only), descending, predicate };
}

function readView(
  {
    row,
    materialized,
  }: { readonly row: AnyRow; readonly materialized: boolean },
  indexes: ReadonlyMap<string, IndexSchema[]>,
): ViewSchema[] {
  const hash = hashIn('view', row);
  const view = name(row['name']);
  return hash === undefined
    ? []
    : [
        {
          name: view,
          hash,
          query: text(row['query']).trim(),
          materialized,
          indexes: indexes.get(view) ?? [],
        },
      ];
}
