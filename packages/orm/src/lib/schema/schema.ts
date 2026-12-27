import { createHash } from 'node:crypto';

import { check, type CheckDefinition } from '../checks.js';
import type { ColumnConfig, ReferentialAction } from '../columns.js';
import type { IndexSpec } from '../indexes.js';
import {
  type AnyColumn,
  type AnyRelation,
  type AnyTable,
  columnName,
  columnOf,
  isTable,
  metaOf,
  TABLE,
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
  /** What the database computes the value from. */
  readonly generated?: GeneratedSchema;
}

export interface GeneratedSchema {
  /** The expression, as written or as the database reports it. */
  readonly expression: string;
  /** Tells expressions apart; undefined for one written by hand in a migration. */
  readonly hash: string | undefined;
}

export interface IndexSchema {
  readonly name: string;
  readonly columns: readonly string[];
  readonly unique: boolean;
  /** The columns ordered descending. */
  readonly descending: readonly string[];
  /** How the index is built, when not `btree`. */
  readonly method: string | undefined;
  /** The condition of a partial index, as written or as the database reports it. */
  readonly predicate: string | undefined;
  /** What a search index is built on in place of columns. Its name carries a hash of it. */
  readonly expression?: string | undefined;
  /** The operators a vector index is for, which say how it measures distance. */
  readonly operators?: string | undefined;
}

export interface ForeignKeySchema {
  readonly name: string;
  readonly columns: readonly string[];
  readonly table: string;
  readonly references: readonly string[];
  readonly onDelete: ReferentialAction;
}

export interface CheckSchema {
  /** The constraint's name, which carries a hash of its condition. */
  readonly name: string;
  /** The condition, as written or as the database reports it. */
  readonly condition: string;
}

/** A constraint that a migration written by hand gave a table. */
export interface HandWrittenConstraint {
  /** The column it was written on, unless it stands on its own. */
  readonly column: string | undefined;
  /** The constraint, as `create table` takes it. */
  readonly definition: string;
}

/** What a table has from migrations written by hand, and definitions cannot say. */
export interface HandWrittenParts {
  readonly constraints: readonly HandWrittenConstraint[];
  /** How columns compare text, by column name. */
  readonly collations: ReadonlyMap<string, string>;
  /** What follows the columns in `create table`. */
  readonly options: string;
  /** Creates its triggers, and the indexes on expressions. */
  readonly statements: readonly string[];
}

export interface TableSchema {
  readonly name: string;
  readonly columns: readonly ColumnSchema[];
  readonly primaryKey: readonly string[];
  readonly indexes: readonly IndexSchema[];
  readonly foreignKeys: readonly ForeignKeySchema[];
  readonly checks: readonly CheckSchema[];
  /** Set where changing a table can mean building it again. */
  readonly handWritten?: HandWrittenParts;
}

export interface ViewSchema {
  readonly name: string;
  /** The query, as written or as the database reports it. */
  readonly query: string;
  /** Tells queries apart. */
  readonly hash: string;
  readonly materialized: boolean;
  readonly indexes: readonly IndexSchema[];
}

/** Tables and views as a database has them, or as definitions describe them. */
export interface DatabaseSchema {
  readonly tables: readonly TableSchema[];
  /** The views made from definitions, in the order they were created. */
  readonly views: readonly ViewSchema[];
}

export interface ColumnContext {
  readonly name: string;
  readonly primaryKey: readonly string[];
}

/** How a database describes columns, for comparing definitions with what it has. */
export interface ColumnDialect {
  /** A name as SQL has it. Defaults to double quotes around it. */
  quote?: (name: string) => string;
  /** What the database does for an action on delete that it has under another name. */
  referentialAction?: (action: ReferentialAction) => ReferentialAction;
  column: (config: ColumnConfig, context: ColumnContext) => ColumnSchema;
  /** What to index for searches of columns, by name; left out where the database keeps no such index. */
  searchIndex?: (
    columns: readonly string[],
    language: string,
  ) => Pick<IndexSchema, 'method' | 'expression'>;
  /** How to index a vector column; left out where the database cannot. */
  vectorIndex?: (
    config: ColumnConfig,
  ) => Pick<IndexSchema, 'method' | 'operators'>;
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
  const digest = digestOf(name);
  return `${name.slice(0, MAX_NAME - digest.length - suffix.length - 2)}_${digest}_${suffix}`;
}

function digestOf(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 8);
}

/** Whether a check constraint's name is one `check()` gives, rather than one written by hand. */
export function isManagedCheck(name: string): boolean {
  return /_[0-9a-f]{8}_check$/.test(name);
}

/** A name as the dialect's SQL has it. */
export function quoted(dialect: ColumnDialect, name: string): string {
  return dialect.quote?.(name) ?? `"${name.replaceAll('"', '""')}"`;
}

/** The schema that table definitions describe. */
export function describeTables(
  tables: readonly AnyTable[],
  dialect: ColumnDialect,
): DatabaseSchema {
  const defined = uniqueTables(tables);
  return {
    tables: defined
      .filter((table) => metaOf(table).view === undefined)
      .map((table) => describeTable(table, dialect)),
    views: defined.flatMap(describeView),
  };
}

function describeView(table: AnyTable): ViewSchema[] {
  const { name, keys, indexes, view } = metaOf(table);
  return view === undefined
    ? []
    : [
        {
          ...view,
          name,
          hash: digestOf(view.query),
          indexes: indexesOf(
            name,
            keys.map((key) => columnOf(table, key)),
            indexes,
          ),
        },
      ];
}

/** Tables among a module's exports, once each by name. */
export function tablesIn(values: Iterable<unknown>): AnyTable[] {
  return uniqueTables([...values].filter(isTable));
}

function uniqueTables(tables: readonly AnyTable[]): AnyTable[] {
  const byName = new Map<string, AnyTable>();
  for (const table of tables) {
    const seen = byName.get(tableName(table));
    byName.set(
      tableName(table),
      seen === undefined ? table : merged(seen, table),
    );
  }
  return [...byName.values()];
}

function merged(first: AnyTable, second: AnyTable): AnyTable {
  const meta = metaOf(first);
  return {
    [TABLE]: {
      ...meta,
      relations: { ...meta.relations, ...metaOf(second).relations },
    },
  };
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
    columns: columns.map((column) => ({
      ...dialect.column(column.config, {
        name: columnName(column),
        primaryKey,
      }),
      ...generatedOf(column),
    })),
    indexes: withRelationIndexes(
      table,
      [...primaryKey],
      [
        ...indexesOf(name, columns, meta.indexes).flatMap((index) =>
          asVectorIndex(index, columns, dialect),
        ),
        ...searchIndexes(table, dialect),
      ],
    ),
    foreignKeys: uniqueForeignKeys(
      Object.values(meta.relations).flatMap((relation) =>
        foreignKeyOf(table, relation, dialect),
      ),
    ),
    checks: [
      ...meta.checks,
      ...columns.flatMap((column) => valueCheck(column, dialect)),
    ].map(({ name: rule, condition }) => ({
      name: constraintName([name, rule, digestOf(condition)], 'check'),
      condition,
    })),
  };
}

function generatedOf(column: AnyColumn): Pick<ColumnSchema, 'generated'> {
  const { generated: expression } = column.config;
  return expression === undefined
    ? {}
    : { generated: { expression, hash: digestOf(expression) } };
}

function valueCheck(
  column: AnyColumn,
  dialect: ColumnDialect,
): CheckDefinition[] {
  const { values, checked } = column.config;
  if (values === undefined || checked !== true) {
    return [];
  }
  const name = columnName(column);
  const allowed = values.map((value) => `'${value.replaceAll("'", "''")}'`);
  return [check(name, `${quoted(dialect, name)} in (${allowed.join(', ')})`)];
}

function asVectorIndex(
  index: IndexSchema,
  columns: readonly AnyColumn[],
  dialect: ColumnDialect,
): IndexSchema[] {
  const column = columns.find(
    (candidate) =>
      candidate.config.kind === 'vector' &&
      index.columns.includes(columnName(candidate)),
  );
  if (column === undefined) {
    return [index];
  }
  if (index.unique || index.columns.length > 1) {
    throw new TypeError(
      `Index ${index.name} holds vectors, so it can neither be unique nor have other columns.`,
    );
  }
  return dialect.vectorIndex === undefined
    ? []
    : [{ ...index, ...dialect.vectorIndex(column.config) }];
}

function searchIndexes(table: AnyTable, dialect: ColumnDialect): IndexSchema[] {
  const { name, search } = metaOf(table);
  if (search === undefined) {
    return [];
  }
  const index = dialect.searchIndex?.(
    search.columns.map((key) => columnName(columnOf(table, key))),
    search.language,
  );
  return index?.expression === undefined
    ? []
    : [
        {
          name: constraintName([name, digestOf(index.expression)], 'search'),
          columns: [],
          unique: false,
          descending: [],
          predicate: undefined,
          ...index,
        },
      ];
}

function indexesOf(
  table: string,
  columns: readonly AnyColumn[],
  specs: readonly IndexSpec[],
): IndexSchema[] {
  const definitions: IndexSpec[] = [
    ...columns
      .filter((column) => column.config.unique || column.config.index)
      .map((column) => ({
        columns: [{ column, descending: false }],
        unique: column.config.unique,
        method: undefined,
        predicate: undefined,
      })),
    ...specs,
  ];
  return definitions.map((definition) => {
    const names = definition.columns.map(({ column }) => columnName(column));
    return {
      name: indexName(table, names, definition),
      columns: names,
      unique: definition.unique,
      descending: definition.columns
        .filter(({ descending }) => descending)
        .map(({ column }) => columnName(column)),
      method: definition.method === 'btree' ? undefined : definition.method,
      predicate: definition.predicate,
    };
  });
}

function indexName(
  table: string,
  columns: readonly string[],
  definition: IndexSpec,
): string {
  const parts = [table, ...columns];
  if (definition.predicate !== undefined) {
    parts.push(digestOf(definition.predicate));
  }
  return constraintName(parts, definition.unique ? 'key' : 'idx');
}

function withRelationIndexes(
  table: AnyTable,
  primaryKey: readonly string[],
  indexes: readonly IndexSchema[],
): IndexSchema[] {
  const leading = new Set(
    [primaryKey, ...indexes.filter(isFull).map((index) => index.columns)]
      .map((columns) => columns.at(0))
      .filter((column) => column !== undefined),
  );
  const added: IndexSchema[] = [];
  const relations = Object.values(metaOf(table).relations).filter(
    (relation) => relation.kind === 'one' && relation.index,
  );
  for (const relation of relations) {
    const from = columnName(columnOf(table, relation.from));
    if (!leading.has(from)) {
      leading.add(from);
      added.push({
        name: constraintName([tableName(table), from], 'idx'),
        columns: [from],
        unique: false,
        descending: [],
        method: undefined,
        predicate: undefined,
      });
    }
  }
  return [...indexes, ...added];
}

function isFull(index: IndexSchema): boolean {
  return index.predicate === undefined && index.method === undefined;
}

function foreignKeyOf(
  table: AnyTable,
  relation: AnyRelation,
  { referentialAction }: ColumnDialect,
): ForeignKeySchema[] {
  if (relation.kind !== 'one' || relation.onDelete === undefined) {
    return [];
  }
  const from = columnName(columnOf(table, relation.from));
  return [
    {
      name: constraintName([tableName(table), from], 'fkey'),
      columns: [from],
      table: tableName(relation.target),
      references: [columnName(columnOf(relation.target, relation.to))],
      onDelete: referentialAction?.(relation.onDelete) ?? relation.onDelete,
    },
  ];
}

function uniqueForeignKeys(
  keys: readonly ForeignKeySchema[],
): ForeignKeySchema[] {
  const byName = new Map<string, ForeignKeySchema>();
  for (const key of keys) {
    const seen = byName.get(key.name);
    if (
      seen !== undefined &&
      (seen.table !== key.table || seen.onDelete !== key.onDelete)
    ) {
      throw new Error(
        `Two relations declare foreign keys on ${key.columns.join(', ')} that differ; set foreignKey: false on one of them.`,
      );
    }
    byName.set(key.name, key);
  }
  return [...byName.values()];
}
