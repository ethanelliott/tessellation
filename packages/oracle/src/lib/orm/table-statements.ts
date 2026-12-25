import {
  type CheckSchema,
  type ColumnSchema,
  constraintName,
  type ForeignKeySchema,
  type IndexSchema,
  type TableSchema,
} from '@tessellation/orm/dialect';

import { quote, withQuotedNames } from '../names.js';
import { columnDefinition } from './columns.js';

export interface Output {
  readonly droppedIndexes: string[];
  readonly main: string[];
  readonly dropped: string[];
  readonly indexes: string[];
  readonly foreignKeys: string[];
  readonly warnings: string[];
  readonly views: string[];
}

function list(names: readonly string[]): string {
  return names.map(quote).join(', ');
}

export function primaryKeyName(table: string): string {
  return quote(constraintName([table], 'pkey'));
}

function primaryKey({ name, primaryKey: columns }: TableSchema): string {
  return `constraint ${primaryKeyName(name)} primary key (${list(columns)})`;
}

export function addPrimaryKey(table: TableSchema): string {
  return `alter table ${quote(table.name)} add ${primaryKey(table)}`;
}

export function checkConstraint({ name, condition }: CheckSchema): string {
  return `constraint ${quote(name)} check (${withQuotedNames(condition)})`;
}

export function createTable(table: TableSchema): string {
  const lines = [
    ...table.columns.map(columnDefinition),
    ...(table.primaryKey.length === 0 ? [] : [primaryKey(table)]),
    ...table.checks.map(checkConstraint),
  ];
  return `create table ${quote(table.name)} (\n  ${lines.join(',\n  ')}\n)`;
}

export function createIndex(table: string, index: IndexSchema): string {
  if (index.method !== undefined) {
    throw new TypeError(
      `Oracle has no ${index.method} indexes, such as ${index.name} asks for.`,
    );
  }
  const columns = index.columns.map((name) => {
    const column =
      index.predicate === undefined
        ? quote(name)
        : `case when ${withQuotedNames(index.predicate)} then ${quote(name)} end`;
    return index.descending.includes(name) ? `${column} desc` : column;
  });
  return `create ${index.unique ? 'unique index' : 'index'} ${quote(index.name)} on ${quote(table)} (${columns.join(', ')})`;
}

export function addForeignKey(
  table: string,
  foreignKey: ForeignKeySchema,
): string {
  const onDelete =
    foreignKey.onDelete === 'no action'
      ? ''
      : ` on delete ${foreignKey.onDelete}`;
  return `alter table ${quote(table)} add constraint ${quote(foreignKey.name)} foreign key (${list(foreignKey.columns)}) references ${quote(foreignKey.table)} (${list(foreignKey.references)})${onDelete}`;
}

export function noteGenerated(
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
