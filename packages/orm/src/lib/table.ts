import type { CheckDefinition } from './checks.js';
import type { Column, GeneratedColumn, ReferentialAction } from './columns.js';
import {
  indexColumn,
  type IndexColumns,
  type IndexDefinition,
  type IndexSpec,
  type KeyColumn,
  type KeyColumns,
} from './indexes.js';
import { type SearchOptions, type SearchSpec, searchSpec } from './search.js';

export const TABLE = Symbol.for('tessellation.table');

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a column of any value, nullability and optionality.
export type AnyColumn = Column<any>;
export type Columns = Record<string, AnyColumn>;

/** A relation to one row of `Target`, made by `r.one()`. */
export interface One<Target extends AnyTable, Null extends boolean> {
  readonly kind: 'one';
  readonly target: Target;
  readonly from: string;
  readonly to: string;
  /** The foreign key's action on delete, or undefined for no foreign key. */
  readonly onDelete: ReferentialAction | undefined;
  /** Whether the schema indexes `from`. */
  readonly index: boolean;
  readonly phantom?: Null;
}

/** The table linking two others in a many-to-many relation, and its columns that point at each. */
export interface Link {
  readonly table: AnyTable;
  readonly from: string;
  readonly to: string;
}

/**
 * A relation to rows of `Target`: those that point at this one, made by
 * `r.many()`, or those linked to it by another table, by `r.manyToMany()`.
 */
export interface Many<Target extends AnyTable> {
  readonly kind: 'many';
  readonly target: Target;
  readonly from: string;
  readonly to: string;
  /** Where the links are, for `r.manyToMany()`. */
  readonly link?: Link;
  /** The order of the rows, unless a query gives another. */
  readonly orderBy?: Readonly<Record<string, 'asc' | 'desc'>>;
}

export type AnyRelation = One<AnyTable, boolean> | Many<AnyTable>;
export type Relations = Record<string, AnyRelation>;

interface ViewSpec {
  readonly query: string;
  readonly materialized: boolean;
}

export interface TableMeta<C extends Columns = Columns, R = unknown> {
  readonly name: string;
  readonly columns: C;
  readonly keys: readonly string[];
  readonly primaryKey: readonly string[];
  readonly indexes: readonly IndexSpec[];
  readonly checks: readonly CheckDefinition[];
  readonly deletedAt: string | undefined;
  readonly version: string | undefined;
  readonly scoped: readonly string[];
  readonly search: SearchSpec | undefined;
  readonly relations: Relations;
  readonly view?: ViewSpec;
  readonly phantom?: R;
}

/** A table defined with `table()`: its columns, and the relations added with `relations()`. */
export type Table<C extends Columns = Columns, R = unknown> = C & {
  readonly [TABLE]: TableMeta<C, R>;
};

/** Any table. */
export interface AnyTable {
  readonly [TABLE]: TableMeta;
}

export type ColumnsOf<T extends AnyTable> = T[typeof TABLE]['columns'];
export type RelationsOf<T extends AnyTable> = NonNullable<
  T[typeof TABLE]['phantom']
>;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

type ValueOf<C> =
  C extends Column<infer V, infer Null>
    ? Null extends true
      ? V | null
      : V
    : never;

type OptionalKeys<C extends Columns> = {
  [K in keyof C]: C[K] extends Column<unknown, boolean, true> ? K : never;
}[keyof C];

type WritableKeys<C extends Columns> = {
  [K in keyof C]: C[K] extends GeneratedColumn ? never : K;
}[keyof C];

/** A row of a table, as queries return it. */
export type Row<T extends AnyTable> = Simplify<{
  -readonly [K in keyof ColumnsOf<T>]: ValueOf<ColumnsOf<T>[K]>;
}>;

/** The values for an insert: columns with defaults, and nullable ones, may be left out. */
export type Insert<T extends AnyTable> = Simplify<
  {
    -readonly [
      K in Exclude<WritableKeys<ColumnsOf<T>>, OptionalKeys<ColumnsOf<T>>>
    ]: ValueOf<ColumnsOf<T>[K]>;
  } & {
    -readonly [
      K in Extract<OptionalKeys<ColumnsOf<T>>, WritableKeys<ColumnsOf<T>>>
    ]?: ValueOf<ColumnsOf<T>[K]>;
  }
>;

/** The values for an update: any columns but generated ones. */
export type Update<T extends AnyTable> = Simplify<{
  -readonly [K in WritableKeys<ColumnsOf<T>>]?: ValueOf<ColumnsOf<T>[K]>;
}>;

export interface TableOptions<C extends Columns> {
  /** How keys become column names: `snake_case` (the default) or `preserve`. */
  casing?: 'snake_case' | 'preserve';
  /** Indexes beyond `.index()` and `.unique()` on a column: over several columns, partial, descending or with another method. */
  indexes?: (columns: IndexColumns<C>) => readonly IndexDefinition<C>[];
  /** Rules every row must pass: `` (c) => [check('positive', `${c.servings.sql} > 0`)] ``. */
  checks?: (columns: KeyColumns<C>) => readonly CheckDefinition[];
  /** What `search()` and `matches` look in: `{ columns: ['title', 'body'] }`. */
  search?: SearchOptions<keyof C & string>;
  /** A primary key over several columns. */
  primaryKey?: (columns: KeyColumns<C>) => readonly KeyColumn<C>[];
}

const RESERVED = new Set(['and', 'or', 'not', 'sql']);

/**
 * Defines a table. Its `Row`, `Insert` and `Update` types follow from the
 * columns; keys become snake_case column names unless `casing` is `preserve`.
 *
 * ```ts
 * export const recipes = table('recipes', {
 *   id: id(),
 *   name: text(),
 *   servings: integer().default(2),
 *   authorId: uuid(),
 *   createdAt: createdAt(),
 * });
 * type Recipe = Row<typeof recipes>;
 * ```
 */
export function table<const C extends Columns>(
  name: string,
  columns: C,
  options: TableOptions<C> = {},
): Table<C> {
  const bound: Columns = {};
  for (const [key, column] of Object.entries(columns)) {
    if (RESERVED.has(key)) {
      throw new Error(
        `Table ${name} cannot have a column keyed "${key}": and, or, not and sql have their own meaning in where.`,
      );
    }
    const columnName =
      column.config.name ??
      (options.casing === 'preserve' ? key : snakeCase(key));
    bound[key] = column.bind({ table: name, key, name: columnName });
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- every key of C was bound above.
  const typed = bound as C;
  const keys = Object.keys(columns);
  const references = indexColumns(typed);
  const primaryKey =
    options.primaryKey?.(references).map(({ column }) => keyOf(column)) ??
    keys.filter((key) => typed[key].config.primaryKey);
  return {
    ...typed,
    [TABLE]: {
      name,
      columns: typed,
      keys,
      primaryKey,
      indexes: options.indexes?.(references) ?? [],
      checks: options.checks?.(references) ?? [],
      deletedAt: soleRole(name, typed, 'deletedAt'),
      version: soleRole(name, typed, 'version'),
      scoped: keys.filter((key) => typed[key].config.scopedTo !== undefined),
      search: searchSpec(name, typed, options.search),
      relations: {},
    },
  };
}

function soleRole(
  name: string,
  columns: Columns,
  role: 'deletedAt' | 'version',
): string | undefined {
  const keys = Object.keys(columns).filter(
    (key) => columns[key].config.role === role,
  );
  if (keys.length > 1) {
    throw new Error(`Table ${name} can have one ${role}() column, not two.`);
  }
  return keys.at(0);
}

function indexColumns<C extends Columns>(columns: C): IndexColumns<C> {
  const references: Partial<Record<keyof C, IndexColumns<C>[keyof C]>> = {};
  for (const key of Object.keys(columns) as (keyof C & string)[]) {
    references[key] = indexColumn(columns[key], columnName(columns[key]));
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- every key of C was set above.
  return references as IndexColumns<C>;
}

export function isTable(value: unknown): value is AnyTable {
  return typeof value === 'object' && value !== null && TABLE in value;
}

export function metaOf(table: AnyTable): TableMeta {
  return table[TABLE];
}

/** The table's name in the database. */
export function tableName(table: AnyTable): string {
  return metaOf(table).name;
}

function keyOf(column: AnyColumn): string {
  if (column.binding === undefined) {
    throw new Error('Use the columns of a table(), such as users.id.');
  }
  return column.binding.key;
}

export function columnOf(table: AnyTable, key: string): AnyColumn {
  const { columns } = metaOf(table);
  if (!Object.hasOwn(columns, key)) {
    throw new TypeError(`${tableName(table)} has no column ${key}.`);
  }
  return columns[key];
}

export function scopeOf(table: AnyTable): Record<string, unknown> {
  const { scoped } = metaOf(table);
  return Object.fromEntries(
    scoped
      .map((key) => [key, columnOf(table, key).config.scopedTo?.()] as const)
      .filter(([, value]) => value !== undefined),
  );
}

export function columnName(column: AnyColumn): string {
  if (column.binding === undefined) {
    throw new Error('Use the columns of a table(), such as users.id.');
  }
  return column.binding.name;
}

function snakeCase(key: string): string {
  return key
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replaceAll(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

export function checkComparable(table: AnyTable, key: string): void {
  if (columnOf(table, key).config.encryptedFor !== undefined) {
    throw new TypeError(
      `${key} is encrypted, so the database can't compare or sort it. Ask for null or ne(null), or keep a signature of the value in another column.`,
    );
  }
}
