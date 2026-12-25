import type { SchemaChange, TableChange, ViewChange } from '@tessellation/orm';
import type {
  ColumnSchema,
  ForeignKeySchema,
  IndexSchema,
  RenderedMigration,
  SchemaDialect,
  TableSchema,
} from '@tessellation/orm/dialect';

import { column, columnDefinition, isLiteral, quote } from './columns.js';

type InnerChange = Exclude<TableChange, { kind: 'createTable' | 'dropTable' }>;

function list(names: readonly string[]): string {
  return names.map(quote).join(', ');
}

function foreignKey(key: ForeignKeySchema): string {
  const onDelete =
    key.onDelete === 'no action' ? '' : ` on delete ${key.onDelete}`;
  return `constraint ${quote(key.name)} foreign key (${list(key.columns)}) references ${quote(key.table)} (${list(key.references)})${onDelete}`;
}

function createTable(table: TableSchema, name = table.name): string {
  const lines = table.columns.map(columnDefinition);
  const identity = table.columns.some((definition) => definition.identity);
  if (table.primaryKey.length > 0 && !identity) {
    lines.push(`primary key (${list(table.primaryKey)})`);
  }
  lines.push(
    ...table.foreignKeys.map(foreignKey),
    ...table.checks.map(
      ({ name: rule, condition }) =>
        `constraint ${quote(rule)} check (${condition})`,
    ),
  );
  return `create table ${quote(name)} (\n  ${lines.join(',\n  ')}\n)`;
}

function createIndex(table: string, index: IndexSchema): string {
  if (index.method !== undefined) {
    throw new Error(
      `Index ${index.name} uses ${index.method}; SQLite only builds btree indexes.`,
    );
  }
  const columns = index.columns.map((name) =>
    index.descending.includes(name) ? `${quote(name)} desc` : quote(name),
  );
  const where =
    index.predicate === undefined ? '' : ` where ${index.predicate}`;
  return `create ${index.unique ? 'unique index' : 'index'} ${quote(index.name)} on ${quote(table)} (${columns.join(', ')})${where}`;
}

function addsInPlace(change: InnerChange): boolean {
  if (change.kind === 'dropColumn') {
    return !change.current.columns.some(isGenerated);
  }
  if (change.kind !== 'addColumn') {
    return ['createIndex', 'dropIndex'].includes(change.kind);
  }
  const added = change.column;
  const fixedDefault =
    added.default === undefined ? added.nullable : isLiteral(added.default);
  return fixedDefault && !added.identity && !isGenerated(added);
}

function isGenerated(column: ColumnSchema): boolean {
  return column.generated !== undefined;
}

function inPlace(change: InnerChange): string {
  const table = quote(change.table.name);
  switch (change.kind) {
    case 'addColumn':
      return `alter table ${table} add column ${columnDefinition(change.column)}`;
    case 'dropColumn':
      return `alter table ${table} drop column ${quote(change.column.name)}`;
    case 'createIndex':
      return createIndex(change.table.name, change.index);
    case 'dropIndex':
      return `drop index ${quote(change.index.name)}`;
    default:
      throw new Error(`${change.kind} needs the table rebuilt.`);
  }
}

function rebuild(table: TableSchema, current: TableSchema): string[] {
  const name = quote(table.name);
  const temporary = `${table.name}__new`;
  const kept = table.columns
    .filter((definition) => !isGenerated(definition))
    .map((definition) => definition.name)
    .filter((key) => current.columns.some((old) => old.name === key));
  return [
    createTable(table, temporary),
    `insert into ${quote(temporary)} (${list(kept)}) select ${list(kept)} from ${name}`,
    `drop table ${name}`,
    `alter table ${quote(temporary)} rename to ${name}`,
    ...table.indexes.map((index) => createIndex(table.name, index)),
  ];
}

function dropTables(changes: readonly TableChange[]): string[] {
  const remaining = changes
    .filter((change) => change.kind === 'dropTable')
    .map((change) => change.table);
  const ordered: string[] = [];
  while (remaining.length > 0) {
    const index = remaining.findIndex(
      (table) =>
        !remaining.some(
          (other) =>
            other !== table &&
            other.foreignKeys.some((key) => key.table === table.name),
        ),
    );
    const [next] = remaining.splice(Math.max(index, 0), 1);
    ordered.push(`drop table ${quote(next.name)}`);
  }
  return ordered;
}

function alterWarnings(
  change: Extract<TableChange, { kind: 'alterColumn' }>,
): string[] {
  const table = change.table.name;
  return [
    ...(change.from.type === change.to.type
      ? []
      : [
          `${table}.${change.to.name} changes type from ${change.from.type} to ${change.to.type}; values are copied as they are`,
        ]),
    ...(change.from.nullable && !change.to.nullable
      ? [
          `${table}.${change.to.name} becomes not null; this fails if it holds nulls`,
        ]
      : []),
  ];
}

function warningsFor(change: TableChange): string[] {
  const table = change.table.name;
  switch (change.kind) {
    case 'dropTable':
      return [`table ${table} is dropped with its data`];
    case 'dropColumn':
      return [`${table}.${change.column.name} is dropped with its data`];
    case 'addColumn':
      return !change.column.nullable &&
        change.column.default === undefined &&
        !change.column.identity &&
        !isGenerated(change.column)
        ? [
            `${table}.${change.column.name} is not null with no default; adding it fails if ${table} has rows`,
          ]
        : [];
    case 'alterColumn':
      return isGenerated(change.to) && !isGenerated(change.from)
        ? [
            `${table}.${change.to.name} is dropped with its data, and computed from now on`,
          ]
        : alterWarnings(change);
    case 'addCheck':
      return [
        `check ${change.check.name} is added to ${table}; this fails if a row breaks it`,
      ];
    default:
      return [];
  }
}

function tablesToRebuild(changes: readonly TableChange[]): Set<string> {
  const names = new Set<string>();
  for (const change of changes) {
    if (
      change.kind !== 'createTable' &&
      change.kind !== 'dropTable' &&
      !addsInPlace(change)
    ) {
      names.add(change.table.name);
    }
  }
  return names;
}

function viewStatement({ kind, view }: ViewChange): string {
  if (view.materialized) {
    throw new Error(
      `SQLite has no materialized views, so ${view.name} cannot be one.`,
    );
  }
  return kind === 'dropView'
    ? `drop view ${quote(view.name)}`
    : `create view ${quote(view.name)} as /* tessellation:view:${view.hash} */ ${view.query}`;
}

function disturbsViews(change: TableChange): boolean {
  return (
    change.kind === 'dropTable' ||
    change.kind === 'dropColumn' ||
    (change.kind !== 'createTable' && !addsInPlace(change))
  );
}

function render(all: readonly SchemaChange[]): RenderedMigration {
  const changes = all.filter((change) => 'table' in change);
  const views = (kind: ViewChange['kind']): string[] =>
    all
      .filter((change) => 'view' in change)
      .filter((change) => change.kind === kind)
      .map(viewStatement);
  const rebuilt = tablesToRebuild(changes);
  const done = new Set<string>();
  const statements: string[] = views('dropView');
  for (const change of changes) {
    const table = change.table.name;
    if (change.kind === 'dropTable') {
      continue;
    }
    if (change.kind === 'createTable') {
      statements.push(
        createTable(change.table),
        ...change.table.indexes.map((index) => createIndex(table, index)),
      );
    } else if (!rebuilt.has(table)) {
      statements.push(inPlace(change));
    } else if (!done.has(table)) {
      done.add(table);
      statements.push(...rebuild(change.table, change.current));
    }
  }
  statements.push(...dropTables(changes), ...views('createView'));
  const warnings = [
    ...changes.flatMap(warningsFor),
    ...[...rebuilt].map(
      (table) =>
        `${table} is rebuilt: copied to a new table, dropped and renamed, with foreign keys off`,
    ),
  ];
  if (rebuilt.size === 0) {
    return { statements, transactional: true, warnings };
  }
  return {
    statements: [
      'pragma foreign_keys = off',
      'begin immediate',
      ...statements,
      'commit',
      'pragma foreign_keys = on',
    ],
    transactional: false,
    warnings,
  };
}

export const sqliteSchema: SchemaDialect = {
  name: 'sqlite',
  importFrom: '@tessellation/sqlite',
  begin: 'begin immediate',
  column,
  disturbsViews,
  render,
};
