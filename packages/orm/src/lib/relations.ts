import type { Column, ReferentialAction } from './columns.js';
import type { OrderBy } from './find-options.js';
import {
  type AnyRelation,
  type AnyTable,
  columnOf,
  type ColumnsOf,
  type Link,
  type Many,
  metaOf,
  type One,
  type Relations,
  TABLE,
  type Table,
  tableName,
} from './table.js';

type KeyOf<T extends AnyTable> = keyof ColumnsOf<T> & string;
type NullOf<C> = C extends Column<unknown, infer Null> ? Null : never;

type ValueAt<T extends AnyTable, K> = K extends keyof ColumnsOf<T>
  ? ColumnsOf<T>[K] extends Column<infer V>
    ? V
    : never
  : never;

type KeysTaking<T extends AnyTable, V> = [V] extends [never]
  ? never
  : { [K in KeyOf<T>]: [V] extends [ValueAt<T, K>] ? K : never }[KeyOf<T>];

type KeysFitting<T extends AnyTable, V> = [V] extends [never]
  ? never
  : { [K in KeyOf<T>]: [ValueAt<T, K>] extends [V] ? K : never }[KeyOf<T>];

type PrimaryKeys<T extends AnyTable> = {
  [K in KeyOf<T>]: ColumnsOf<T>[K] extends Column<
    unknown,
    boolean,
    boolean,
    true
  >
    ? K
    : never;
}[KeyOf<T>];

type IsUnion<U, All = U> = U extends unknown
  ? [All] extends [U]
    ? false
    : true
  : never;

type SoleKey<T extends AnyTable> = [PrimaryKeys<T>] extends [never]
  ? never
  : true extends IsUnion<PrimaryKeys<T>>
    ? never
    : PrimaryKeys<T>;

/** The foreign key and index a `one()` relation adds to the schema. */
interface OneOptions {
  /** What happens to this row when the row it points to is deleted. Defaults to `no action`. */
  onDelete?: ReferentialAction;
  /** Set false to leave the foreign key out of the schema. */
  foreignKey?: boolean;
  /**
   * Set false to leave out the index on the relation's column. It is added
   * unless an index already starts with that column, and speeds up deletes
   * the foreign key checks and `many()` loads from the other side.
   */
  index?: boolean;
}

/** How the rows of a `many()` or `manyToMany()` relation are read. */
interface ManyOptions<Target extends AnyTable> {
  /**
   * The order of the rows, unless a query gives another. Rows that it leaves
   * equal, or all rows without it, are in the order of the primary key.
   */
  orderBy?: OrderBy<Target>;
}

/**
 * Declares how a table's rows link to another table's. Every key is checked
 * against the tables' columns, and the two sides must hold the same type of
 * value.
 */
export interface RelationBuilder<T extends AnyTable> {
  /**
   * The row this row's `from` column points to, by the target's primary key
   * or its column `to`. Null when `from` is nullable. Adds a foreign key from
   * `from` to the target unless `foreignKey` is false.
   */
  one: {
    <
      Target extends AnyTable,
      K extends KeysFitting<T, ValueAt<Target, SoleKey<Target>>>,
    >(
      target: Target,
      from: K,
      options?: OneOptions,
    ): One<Target, NullOf<ColumnsOf<T>[K]>>;
    <Target extends AnyTable, K extends KeyOf<T>>(
      target: Target,
      from: K,
      to: KeysTaking<Target, ValueAt<T, K>>,
      options?: OneOptions,
    ): One<Target, NullOf<ColumnsOf<T>[K]>>;
  };
  /**
   * The rows of the target whose `to` column points to this row's primary
   * key, or its column `from`. Adds no foreign key: declare it with `one()`
   * on the target. `orderBy` is their order: `{ position: 'asc' }`.
   */
  many: {
    <Target extends AnyTable>(
      target: Target,
      to: KeysTaking<Target, ValueAt<T, SoleKey<T>>>,
      options?: ManyOptions<Target>,
    ): Many<Target>;
    <Target extends AnyTable, F extends KeyOf<T>>(
      target: Target,
      to: KeysTaking<Target, ValueAt<T, F>>,
      from: F,
      options?: ManyOptions<Target>,
    ): Many<Target>;
  };
  /**
   * The rows of the target that a third table links to this row: `from` is
   * that table's column holding this row's primary key, and `to` its column
   * holding the target's. Adds nothing to the schema: declare the foreign
   * keys with `one()` on the linking table.
   */
  manyToMany: <Target extends AnyTable, L extends AnyTable>(
    target: Target,
    link: L,
    keys: {
      from: KeysTaking<L, ValueAt<T, SoleKey<T>>>;
      to: KeysTaking<L, ValueAt<Target, SoleKey<Target>>>;
    } & ManyOptions<Target>,
  ) => Many<Target>;
}

/**
 * Adds relations to a table, for `find({ with })`, and the foreign keys of
 * its `one()` relations to the schema. Returns the table with them; define
 * tables first, then relations, so each can name the others.
 *
 * ```ts
 * export const recipes = relations(recipeTable, (r) => ({
 *   author: r.one(users, 'authorId', { onDelete: 'cascade' }),
 *   parent: r.one(recipeTable, 'parentId'),
 *   steps: r.many(steps, 'recipeId', { orderBy: { position: 'asc' } }),
 *   tags: r.manyToMany(tags, recipeTags, { from: 'recipeId', to: 'tagId' }),
 * }));
 * ```
 */
export function relations<T extends AnyTable, const R extends Relations>(
  table: T,
  build: (builder: RelationBuilder<T>) => R,
): Table<ColumnsOf<T>, R> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the overloads only narrow which keys the calls above accept.
  const defined = build(builderFor(table) as RelationBuilder<T>);
  const meta = metaOf(table);
  const related: unknown = {
    ...table,
    [TABLE]: { ...meta, relations: { ...meta.relations, ...defined } },
  };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the same columns, with the relations typed.
  return related as Table<ColumnsOf<T>, R>;
}

function builderFor(table: AnyTable): unknown {
  return { one: oneOf(table), ...manyOf(table) };
}

function oneOf(table: AnyTable): unknown {
  return (
    target: AnyTable,
    from: string,
    ...rest: [OneOptions?] | [string, OneOptions?]
  ): AnyRelation => {
    columnOf(table, from);
    const [to, options = {}] =
      typeof rest[0] === 'string' ? [rest[0], rest[1]] : [undefined, rest[0]];
    return {
      kind: 'one',
      target,
      from,
      to: to ?? soleKey(target),
      onDelete:
        options.foreignKey === false || metaOf(target).view !== undefined
          ? undefined
          : (options.onDelete ?? 'no action'),
      index: options.index ?? true,
    };
  };
}

function manyOf(table: AnyTable): object {
  return {
    many: (
      target: AnyTable,
      to: string,
      ...rest: [AnyOrder?] | [string, AnyOrder?]
    ): AnyRelation => {
      columnOf(target, to);
      const [from, options] =
        typeof rest[0] === 'string' ? [rest[0], rest[1]] : [undefined, rest[0]];
      return {
        kind: 'many',
        target,
        from: from ?? soleKey(table),
        to,
        ...orderOf(target, options),
      };
    },
    manyToMany: (
      target: AnyTable,
      link: AnyTable,
      { from, to, ...options }: Omit<Link, 'table'> & AnyOrder,
    ): AnyRelation => {
      columnOf(link, from);
      columnOf(link, to);
      return {
        kind: 'many',
        target,
        from: soleKey(table),
        to: soleKey(target),
        link: { table: link, from, to },
        ...orderOf(target, options),
      };
    },
  };
}

type AnyOrder = Pick<Many<AnyTable>, 'orderBy'>;

function orderOf(target: AnyTable, { orderBy }: AnyOrder = {}): AnyOrder {
  if (orderBy === undefined) {
    return {};
  }
  for (const key of Object.keys(orderBy)) {
    columnOf(target, key);
  }
  return { orderBy };
}

function soleKey(table: AnyTable): string {
  const keys = metaOf(table).primaryKey;
  const key = keys.at(0);
  if (key === undefined || keys.length > 1) {
    throw new Error(
      `${tableName(table)} has no single-column primary key; name the key the relation uses.`,
    );
  }
  return key;
}
