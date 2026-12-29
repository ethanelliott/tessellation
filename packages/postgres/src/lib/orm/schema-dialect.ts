import type { SchemaChange, TableChange, ViewChange } from '@tessellation/orm';
import {
  type CheckSchema,
  type ColumnSchema,
  constraintName,
  type ForeignKeySchema,
  type IndexSchema,
  type RenderedMigration,
  type SchemaDialect,
  type TableSchema,
} from '@tessellation/orm/dialect';

import { column, columnDefinition, quote } from './columns.js';
import { addIdentity, resumeSequence } from './identity.js';
import { searchIndex } from './search.js';
import { addsVectors, vectorIndex } from './vectors.js';

function list(names: readonly string[]): string {
  return names.map(quote).join(', ');
}

function primaryKeyName(table: string): string {
  return constraintName([table], 'pkey');
}

function checkConstraint({ name, condition }: CheckSchema): string {
  return `constraint ${quote(name)} check (${condition})`;
}

function createTable(table: TableSchema): string {
  const lines = table.columns.map(columnDefinition);
  if (table.primaryKey.length > 0) {
    lines.push(
      `constraint ${quote(primaryKeyName(table.name))} primary key (${list(table.primaryKey)})`,
    );
  }
  lines.push(...table.checks.map(checkConstraint));
  return `create table ${quote(table.name)} (\n  ${lines.join(',\n  ')}\n)`;
}

function createIndex(table: string, index: IndexSchema): string {
  const columns = index.columns.map((name) =>
    index.descending.includes(name) ? `${quote(name)} desc` : quote(name),
  );
  const using = index.method === undefined ? '' : ` using ${index.method}`;
  const where =
    index.predicate === undefined ? '' : ` where ${index.predicate}`;
  const operators = index.operators === undefined ? '' : ` ${index.operators}`;
  const target =
    index.expression === undefined
      ? `${columns.join(', ')}${operators}`
      : `(${index.expression})`;
  return `create ${index.unique ? 'unique index' : 'index'} ${quote(index.name)} on ${quote(table)}${using} (${target})${where}`;
}

function addForeignKey(table: string, foreignKey: ForeignKeySchema): string {
  const onDelete =
    foreignKey.onDelete === 'no action'
      ? ''
      : ` on delete ${foreignKey.onDelete}`;
  return `alter table ${quote(table)} add constraint ${quote(foreignKey.name)} foreign key (${list(foreignKey.columns)}) references ${quote(foreignKey.table)} (${list(foreignKey.references)})${onDelete}`;
}

interface Output {
  readonly main: string[];
  readonly dropped: string[];
  readonly indexes: string[];
  readonly foreignKeys: string[];
  readonly warnings: string[];
  readonly views: string[];
}

function noteGenerated(
  table: string,
  columns: readonly ColumnSchema[],
): string[] {
  return columns.flatMap(({ name, generated }) =>
    generated?.hash === undefined
      ? []
      : [
          `comment on column ${quote(table)}.${quote(name)} is 'tessellation:generated:${generated.hash}'`,
        ],
  );
}

type AlterColumn = Extract<TableChange, { kind: 'alterColumn' }>;

function regenerate(change: AlterColumn, output: Output): void {
  const { table, current, from, to } = change;
  const name = quote(table.name);
  const uses = (sql: string): boolean =>
    sql.includes(quote(to.name)) || sql.split(/[^\w$]+/).includes(to.name);
  output.main.push(
    `alter table ${name} drop column ${quote(to.name)}`,
    `alter table ${name} add column ${columnDefinition(to)}`,
    ...noteGenerated(table.name, [to]),
    ...table.checks
      .filter(
        (check) =>
          uses(check.condition) &&
          current.checks.some((old) => old.name === check.name),
      )
      .map((check) => `alter table ${name} add ${checkConstraint(check)}`),
  );
  output.indexes.push(
    ...table.indexes
      .filter(
        (index) =>
          (index.columns.includes(to.name) || uses(index.predicate ?? '')) &&
          current.indexes.some((old) => old.name === index.name),
      )
      .map((index) => createIndex(table.name, index)),
  );
  output.warnings.push(
    ...(from.generated === undefined
      ? [
          `${table.name}.${to.name} is dropped with its data, and computed from now on`,
        ]
      : []),
    `${table.name}.${to.name} is replaced by a new column, so constraints and indexes written by hand on it have to be added again`,
  );
}

function alterColumn(change: AlterColumn, output: Output): void {
  const { from, to } = change;
  if (
    to.generated !== undefined &&
    (to.generated.hash !== from.generated?.hash || to.type !== from.type)
  ) {
    regenerate(change, output);
    return;
  }
  const prefix = `alter table ${quote(change.table.name)} alter column ${quote(to.name)}`;
  if (from.generated?.hash !== undefined && to.generated === undefined) {
    output.main.push(
      `${prefix} drop expression`,
      `comment on column ${quote(change.table.name)}.${quote(to.name)} is null`,
    );
  }
  if (from.identity && !to.identity) {
    output.main.push(`${prefix} drop identity`);
  }
  const defaultDropped = retype(change, prefix, output);
  const currentDefault = defaultDropped ? undefined : from.default;
  if (currentDefault !== to.default) {
    output.main.push(
      to.default === undefined
        ? `${prefix} drop default`
        : `${prefix} set default ${to.default}`,
    );
  }
  if (from.nullable !== to.nullable) {
    changeNullability(change, prefix, output);
  }
  const place = { table: change.table.name, column: to.name };
  if (from.identity && !to.identity) {
    output.main.push(...resumeSequence(place, to.default));
  }
  if (!from.identity && to.identity) {
    output.main.push(addIdentity(place));
  }
}

function retype(change: AlterColumn, prefix: string, output: Output): boolean {
  const { from, to } = change;
  if (from.type === to.type) {
    return false;
  }
  const dropsDefault = from.default !== undefined && !from.identity;
  if (dropsDefault) {
    output.main.push(`${prefix} drop default`);
  }
  output.main.push(
    `${prefix} type ${to.type} using ${conversion(quote(to.name), from.type, to.type)}`,
  );
  const caution = crossesZones(from.type, to.type)
    ? `times without a zone are taken to be UTC, so change "at time zone 'UTC'" if they are not`
    : 'the cast fails on values it cannot convert';
  output.warnings.push(
    `${change.table.name}.${to.name} changes type from ${from.type} to ${to.type}; ${caution}`,
  );
  return dropsDefault;
}

function changeNullability(
  change: AlterColumn,
  prefix: string,
  output: Output,
): void {
  const { to } = change;
  output.main.push(`${prefix} ${to.nullable ? 'drop' : 'set'} not null`);
  if (!to.nullable) {
    output.warnings.push(
      `${change.table.name}.${to.name} becomes not null; this fails if it holds nulls`,
    );
  }
}

function conversion(column: string, from: string, to: string): string {
  if (from.endsWith('[]') && (to === 'jsonb' || to === 'json')) {
    return `to_${to}(${column})`;
  }
  if (gainsDigits(from, to)) {
    return `${column}::text::${to}`;
  }
  if (!crossesZones(from, to)) {
    return `${column}::${to}`;
  }
  if (from === 'date') {
    return `${column}::timestamp at time zone 'UTC'`;
  }
  const converted = `${column} at time zone 'UTC'`;
  return to === 'date' ? `(${converted})::date` : converted;
}

const ZONED = /^timestamp(?:\(\d\))? with time zone$/;
const ZONELESS = /^(?:date|timestamp(?:\(\d\))? without time zone)$/;

function gainsDigits(from: string, to: string): boolean {
  return /^real(?:\[\])?$/.test(from) && /^(?:double|numeric)/.test(to);
}

function crossesZones(from: string, to: string): boolean {
  return (
    (ZONED.test(from) && ZONELESS.test(to)) ||
    (ZONELESS.test(from) && ZONED.test(to))
  );
}

function setPrimaryKey(
  change: Extract<TableChange, { kind: 'setPrimaryKey' }>,
  output: Output,
): void {
  const table = quote(change.table.name);
  if (change.current.primaryKey.length > 0) {
    output.main.push(
      `alter table ${table} drop constraint ${quote(primaryKeyName(change.table.name))}`,
    );
  }
  if (change.table.primaryKey.length > 0) {
    output.main.push(
      `alter table ${table} add constraint ${quote(primaryKeyName(change.table.name))} primary key (${list(change.table.primaryKey)})`,
    );
  }
}

function addColumn(
  change: Extract<TableChange, { kind: 'addColumn' }>,
  output: Output,
): void {
  const { column: added, table } = change;
  output.main.push(
    `alter table ${quote(table.name)} add column ${columnDefinition(added)}`,
    ...noteGenerated(table.name, [added]),
  );
  if (needsValue(added)) {
    output.warnings.push(
      `${table.name}.${added.name} is not null with no default; adding it fails if ${table.name} has rows`,
    );
  }
}

function needsValue(column: ColumnSchema): boolean {
  return (
    !column.nullable &&
    column.default === undefined &&
    !column.identity &&
    column.generated === undefined
  );
}

function renderConstraint(
  change: Extract<
    TableChange,
    { kind: 'addForeignKey' | 'dropForeignKey' | 'addCheck' | 'dropCheck' }
  >,
  output: Output,
): void {
  const { name } = change.table;
  const table = quote(name);
  switch (change.kind) {
    case 'addForeignKey':
      output.foreignKeys.push(addForeignKey(name, change.foreignKey));
      return;
    case 'dropForeignKey':
      output.main.push(
        `alter table ${table} drop constraint ${quote(change.foreignKey.name)}`,
      );
      return;
    case 'addCheck':
      output.main.push(
        `alter table ${table} add ${checkConstraint(change.check)}`,
      );
      output.warnings.push(
        `check ${change.check.name} is added to ${name}; this fails if a row breaks it`,
      );
      return;
    case 'dropCheck':
      output.main.push(
        `alter table ${table} drop constraint ${quote(change.check.name)}`,
      );
  }
}

function renderChange(change: TableChange, output: Output): void {
  const table = change.table.name;
  switch (change.kind) {
    case 'createTable':
      output.main.push(
        createTable(change.table),
        ...noteGenerated(table, change.table.columns),
      );
      output.indexes.push(
        ...change.table.indexes.map((index) => createIndex(table, index)),
      );
      output.foreignKeys.push(
        ...change.table.foreignKeys.map((key) => addForeignKey(table, key)),
      );
      return;
    case 'addColumn':
      addColumn(change, output);
      return;
    case 'dropColumn':
      output.main.push(
        `alter table ${quote(table)} drop column ${quote(change.column.name)}`,
      );
      output.warnings.push(
        `${table}.${change.column.name} is dropped with its data`,
      );
      return;
    case 'alterColumn':
      alterColumn(change, output);
      return;
    case 'setPrimaryKey':
      setPrimaryKey(change, output);
      return;
    case 'createIndex':
      output.indexes.push(createIndex(table, change.index));
      return;
    case 'dropIndex':
      output.main.push(`drop index ${quote(change.index.name)}`);
      return;
    case 'dropTable':
      output.dropped.push(quote(table));
      output.warnings.push(`table ${table} is dropped with its data`);
      return;
    default:
      renderConstraint(change, output);
  }
}

function renderView({ kind, view }: ViewChange, output: Output): void {
  const type = view.materialized ? 'materialized view' : 'view';
  const name = `${type} ${quote(view.name)}`;
  if (kind === 'dropView') {
    output.main.push(`drop ${name}`);
    return;
  }
  output.views.push(
    `create ${name} as ${view.query}`,
    `comment on ${name} is 'tessellation:view:${view.hash}'`,
    ...view.indexes.map((index) => createIndex(view.name, index)),
  );
}

function disturbsViews({ kind }: TableChange): boolean {
  return ['alterColumn', 'dropColumn', 'dropTable', 'setPrimaryKey'].includes(
    kind,
  );
}

function render(changes: readonly SchemaChange[]): RenderedMigration {
  const output: Output = {
    main: [],
    dropped: [],
    indexes: [],
    foreignKeys: [],
    warnings: [],
    views: [],
  };
  for (const change of changes) {
    if ('view' in change) {
      renderView(change, output);
    } else {
      renderChange(change, output);
    }
  }
  return {
    statements: [
      ...(changes.some(addsVectors)
        ? ['create extension if not exists vector']
        : []),
      ...output.main,
      ...output.indexes,
      ...output.foreignKeys,
      ...(output.dropped.length > 0
        ? [`drop table ${output.dropped.join(', ')}`]
        : []),
      ...output.views,
    ],
    transactional: true,
    warnings: output.warnings,
  };
}

export const postgresSchema: SchemaDialect = {
  name: 'postgres',
  importFrom: '@tessellation/postgres',
  begin: 'begin',
  column,
  searchIndex,
  vectorIndex,
  disturbsViews,
  render,
};
