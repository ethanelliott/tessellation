import type { SchemaChange, TableChange, ViewChange } from '@tessellation/orm';
import type {
  ColumnSchema,
  ForeignKeySchema,
  HandWrittenParts,
  IndexSchema,
  RenderedMigration,
  SchemaDialect,
  TableSchema,
} from '@tessellation/orm/dialect';

import {
  column,
  columnDefinition,
  isLiteral,
  quote,
  quoteText,
} from './columns.js';

type InnerChange = Exclude<TableChange, { kind: 'createTable' | 'dropTable' }>;

function list(names: readonly string[]): string {
  return names.map(quote).join(', ');
}

function foreignKey(key: ForeignKeySchema): string {
  const onDelete =
    key.onDelete === 'no action' ? '' : ` on delete ${key.onDelete}`;
  return `constraint ${quote(key.name)} foreign key (${list(key.columns)}) references ${quote(key.table)} (${list(key.references)})${onDelete}`;
}

const NOTHING: HandWrittenParts = {
  constraints: [],
  collations: new Map(),
  options: '',
  statements: [],
};

function createTable(
  table: TableSchema,
  name = table.name,
  handWritten = table.handWritten ?? NOTHING,
): string {
  const lines = table.columns.map((definition) => {
    const collation = handWritten.collations.get(definition.name);
    return `${columnDefinition(definition)}${collation === undefined ? '' : ` collate ${collation}`}`;
  });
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
    ...handWritten.constraints
      .filter(
        (constraint) =>
          constraint.column === undefined ||
          table.columns.some((kept) => kept.name === constraint.column),
      )
      .map(({ definition }) => definition),
  );
  const options = handWritten.options === '' ? '' : ` ${handWritten.options}`;
  return `create table ${quote(name)} (\n  ${lines.join(',\n  ')}\n)${options}`;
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

function rebuild(change: InnerChange): string[] {
  const { table, current } = change;
  const name = quote(table.name);
  const temporary = `${table.name}__new`;
  const kept = table.columns
    .filter((definition) => !isGenerated(definition))
    .map((definition) => definition.name)
    .filter((key) => current.columns.some((old) => old.name === key));
  const handWritten = handWrittenOf(change);
  return [
    createTable(table, temporary, handWritten),
    ...keepIds(table, current, temporary),
    `insert into ${quote(temporary)} (${list(kept)}) select ${list(kept)} from ${name}`,
    `drop table ${name}`,
    `alter table ${quote(temporary)} rename to ${name}`,
    ...table.indexes.map((index) => createIndex(table.name, index)),
    ...handWritten.statements,
  ];
}

function keepIds(
  table: TableSchema,
  current: TableSchema,
  temporary: string,
): string[] {
  const counts = [table, current].every(({ columns }) =>
    columns.some(({ identity }) => identity),
  );
  return counts
    ? [
        `insert into sqlite_sequence (name, seq) select ${quoteText(temporary)}, seq from sqlite_sequence where name = ${quoteText(table.name)}`,
      ]
    : [];
}

function handWrittenOf({ table, current }: InnerChange): HandWrittenParts {
  return table.handWritten ?? current.handWritten ?? NOTHING;
}

function rebuildWarnings(change: InnerChange): string[] {
  const table = change.table.name;
  return [
    `${table} is rebuilt: copied to a new table, dropped and renamed, with foreign keys off`,
    ...(hasParts(handWrittenOf(change))
      ? [
          `${table} keeps the constraints, collations, triggers and indexes that were written by hand; check that they fit the new columns`,
        ]
      : []),
  ];
}

function hasParts({
  constraints,
  collations,
  options,
  statements,
}: HandWrittenParts): boolean {
  return (
    constraints.length + collations.size + statements.length > 0 ||
    options !== ''
  );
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

function tablesToRebuild(
  changes: readonly TableChange[],
): Map<string, InnerChange> {
  const tables = new Map<string, InnerChange>();
  for (const change of changes) {
    if (
      change.kind !== 'createTable' &&
      change.kind !== 'dropTable' &&
      !addsInPlace(change)
    ) {
      tables.set(change.table.name, change);
    }
  }
  return tables;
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
      statements.push(...rebuild(change));
    }
  }
  statements.push(...dropTables(changes), ...views('createView'));
  const warnings = [
    ...changes.flatMap(warningsFor),
    ...[...rebuilt.values()].flatMap(rebuildWarnings),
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
