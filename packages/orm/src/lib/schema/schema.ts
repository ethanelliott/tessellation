import { createHash } from 'node:crypto';

import type { ColumnConfig, ReferentialAction } from '../columns.js';
import {
  type AnyColumn,
  type AnyTable,
  columnName,
  columnOf,
  isTable,
  metaOf,
  tableName,
} from '../table.js';

export interface ColumnSchema {
  readonly name: string;
  /** The type as the database reports it. */
  readonly type: string;
  readonly nullable: boolean;
  /** The default expression, as the database reports it. */
  readonly default: string | undefined;
  /** Whether the database assigns the value. */
  readonly identity: boolean;
}

export interface IndexSchema {
  readonly name: string;
  readonly columns: readonly string[];
  readonly unique: boolean;
}

export interface ForeignKeySchema {
  readonly name: string;
  readonly columns: readonly string[];
  readonly table: string;
  readonly references: readonly string[];
  readonly onDelete: ReferentialAction;
}

export interface TableSchema {
  readonly name: string;
  readonly columns: readonly ColumnSchema[];
  readonly primaryKey: readonly string[];
  readonly indexes: readonly IndexSchema[];
  readonly foreignKeys: readonly ForeignKeySchema[];
}

/** Tables as a database has them, or as definitions describe them. */
export interface DatabaseSchema {
  readonly tables: readonly TableSchema[];
}

export interface ColumnContext {
  readonly name: string;
  readonly primaryKey: readonly string[];
}

/** How a database describes columns, for comparing definitions with what it has. */
export interface ColumnDialect {
  column: (config: ColumnConfig, context: ColumnContext) => ColumnSchema;
}

const MAX_NAME = 63;

/** A constraint or index name, shortened with a hash past 63 characters. */
export function constraintName(
  parts: readonly string[],
  suffix: string,
): string {
  const name = `${parts.join('_')}_${suffix}`;
  if (name.length <= MAX_NAME) {
    return name;
  }
  const digest = createHash('sha1').update(name).digest('hex').slice(0, 8);
  return `${name.slice(0, MAX_NAME - digest.length - suffix.length - 2)}_${digest}_${suffix}`;
}

/** The schema that table definitions describe. */
export function describeTables(
  tables: readonly AnyTable[],
  dialect: ColumnDialect,
): DatabaseSchema {
  return {
    tables: uniqueTables(tables).map((table) => describeTable(table, dialect)),
  };
}

/** Tables among a module's exports, once each by name. */
export function tablesIn(values: Iterable<unknown>): AnyTable[] {
  return uniqueTables([...values].filter(isTable));
}

function uniqueTables(tables: readonly AnyTable[]): AnyTable[] {
  const byName = new Map<string, AnyTable>();
  for (const table of tables) {
    byName.set(tableName(table), byName.get(tableName(table)) ?? table);
  }
  return [...byName.values()];
}

function describeTable(table: AnyTable, dialect: ColumnDialect): TableSchema {
  const meta = metaOf(table);
  const name = meta.name;
  const columns = meta.keys.map((key) => columnOf(table, key));
  const primaryKey = meta.primaryKey.map((key) =>
    columnName(columnOf(table, key)),
  );
  return {
    name,
    primaryKey,
    columns: columns.map((column) =>
      dialect.column(column.config, { name: columnName(column), primaryKey }),
    ),
    indexes: indexesOf(name, columns, meta.indexes),
    foreignKeys: columns.flatMap((column) => foreignKeyOf(name, column)),
  };
}

function indexesOf(
  table: string,
  columns: readonly AnyColumn[],
  extra: readonly {
    readonly columns: readonly AnyColumn[];
    readonly unique: boolean;
  }[],
): IndexSchema[] {
  const definitions = [
    ...columns
      .filter((column) => column.config.unique || column.config.index)
      .map((column) => ({ columns: [column], unique: column.config.unique })),
    ...extra,
  ];
  return definitions.map((definition) => {
    const names = definition.columns.map(columnName);
    return {
      name: constraintName(
        [table, ...names],
        definition.unique ? 'key' : 'idx',
      ),
      columns: names,
      unique: definition.unique,
    };
  });
}

function foreignKeyOf(table: string, column: AnyColumn): ForeignKeySchema[] {
  const reference = column.config.references;
  if (reference === undefined) {
    return [];
  }
  const target = reference.target();
  if (target.binding === undefined) {
    throw new Error(
      `${table}.${columnName(column)} references a column outside a table().`,
    );
  }
  return [
    {
      name: constraintName([table, columnName(column)], 'fkey'),
      columns: [columnName(column)],
      table: target.binding.table,
      references: [target.binding.name],
      onDelete: reference.onDelete,
    },
  ];
}
