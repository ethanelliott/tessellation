import type { Column, ReferentialAction } from './columns.js';
import type { OrderBy } from './find-options.js';
import {
  type AnyRelation,
  type AnyTable,
  columnOf,
  type ColumnsOf,
  isTable,
  type Link,
  type Many,
  metaOf,
  type One,
  type RelationsOf,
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

type Tables = Readonly<Record<string, AnyTable>>;

/** What `r.one()` declares: a relation to one row of the table named `To`. */
export interface OneTo<To, Null extends boolean> {
  readonly to: To;
  readonly nullable?: Null;
}

/** What `r.many()` and `r.manyToMany()` declare: a relation to rows of the table named `To`. */
export interface ManyTo<To> {
  readonly toMany: To;
}

type Declared = Readonly<
  Record<string, OneTo<string, boolean> | ManyTo<string>>
>;

type NameOf<S extends Tables> = keyof S & string;

/**
 * Declares how the rows of table `T` link to those of the tables beside it in
 * `relations()`, which it names. Every key is checked against the tables'
 * columns, and the two sides must hold the same type of value.
 */
export interface RelationBuilder<S extends Tables, T extends AnyTable> {
  /**
   * The row this row's `from` column points to, by the target's primary key
   * or its column `to`. Null when `from` is nullable. Adds a foreign key from
   * `from` to the target unless `foreignKey` is false.
   */
  one: {
    <
      To extends NameOf<S>,
      K extends KeysFitting<T, ValueAt<S[To], SoleKey<S[To]>>>,
    >(
      target: To,
      from: K,
      options?: OneOptions,
    ): OneTo<To, NullOf<ColumnsOf<T>[K]>>;
    <To extends NameOf<S>, K extends KeyOf<T>>(
      target: To,
      from: K,
      to: KeysTaking<S[To], ValueAt<T, K>>,
      options?: OneOptions,
    ): OneTo<To, NullOf<ColumnsOf<T>[K]>>;
  };
  /**
   * The rows of the target whose `to` column points to this row's primary
   * key, or its column `from`. Adds no foreign key: declare it with `one()`
   * on the target. `orderBy` is their order: `{ position: 'asc' }`.
   */
  many: {
    <To extends NameOf<S>>(
      target: To,
      to: KeysTaking<S[To], ValueAt<T, SoleKey<T>>>,
      options?: ManyOptions<S[To]>,
    ): ManyTo<To>;
    <To extends NameOf<S>, F extends KeyOf<T>>(
      target: To,
      to: KeysTaking<S[To], ValueAt<T, F>>,
      from: F,
      options?: ManyOptions<S[To]>,
    ): ManyTo<To>;
  };
  /**
   * The rows of the target that a third table links to this row: `from` is
   * that table's column holding this row's primary key, and `to` its column
   * holding the target's. Adds nothing to the schema: declare the foreign
   * keys with `one()` on the linking table.
   */
  manyToMany: <To extends NameOf<S>, Link extends NameOf<S>>(
    target: To,
    link: Link,
    keys: {
      from: KeysTaking<S[Link], ValueAt<T, SoleKey<T>>>;
      to: KeysTaking<S[Link], ValueAt<S[To], SoleKey<S[To]>>>;
    } & ManyOptions<S[To]>,
  ) => ManyTo<To>;
}

/** The relations `Own` of one table, leading to the tables they name. */
export type Resolved<S extends Tables, R, Own> = {
  [Name in keyof Own]: Own[Name] extends OneTo<
    infer To extends keyof S,
    infer Null
  >
    ? One<Related<S, R, To>, Null>
    : Own[Name] extends ManyTo<infer To extends keyof S>
      ? Many<Related<S, R, To>>
      : never;
};

type Declarations<S extends Tables> = {
  readonly [K in keyof S]?: (r: RelationBuilder<S, S[K]>) => Declared;
};

type OnlyTablesOf<S extends Tables, D> = Readonly<
  Record<Exclude<keyof D, keyof S>, never>
>;

/** The table `K` of those given to `relations()`, with the relations `R` declares for it. */
export type Related<S extends Tables, R, K extends keyof S> = K extends keyof R
  ? Table<ColumnsOf<S[K]>, RelationsOf<S[K]> & Resolved<S, R, R[K]>>
  : S[K];

/** What `relations()` returns: the tables `S`, with the relations `R` declares for each. */
export type RelatedTables<S extends Tables, R> = {
  readonly [K in keyof S]: Related<S, R, K>;
};

type ReturnOf<F> = F extends (r: never) => infer R ? R : never;

/**
 * Declares how tables relate to each other, for `with` and `where`, and the
 * foreign keys of their `one()` relations for the schema. Returns the tables
 * with their relations: export those. Relations can go both ways, and to
 * their own table.
 *
 * ```ts
 * export const { recipes, steps } = relations(
 *   {
 *     recipes: table('recipes', { id: id(), parentId: integer().nullable() }),
 *     steps: table('steps', { id: id(), recipeId: integer(), position: integer() }),
 *   },
 *   {
 *     recipes: (r) => ({
 *       parent: r.one('recipes', 'parentId'),
 *       steps: r.many('steps', 'recipeId', { orderBy: { position: 'asc' } }),
 *     }),
 *     steps: (r) => ({
 *       recipe: r.one('recipes', 'recipeId', { onDelete: 'cascade' }),
 *     }),
 *   },
 * );
 * ```
 */
export function relations<
  const S extends Tables,
  const D extends Declarations<S>,
>(
  tables: S,
  declared: D & OnlyTablesOf<S, D>,
): RelatedTables<S, { readonly [K in keyof D]: ReturnOf<D[K]> }> {
  const erased: unknown = declared;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- what the builder returns are relations, which `OneTo` and `ManyTo` only type.
  const builds = erased as Readonly<Record<string, Build>>;
  const added = new Map<string, Record<string, AnyRelation>>();
  const related: Record<string, AnyTable> = {};
  for (const [name, table] of Object.entries(tables)) {
    if (!isTable(table)) {
      throw new TypeError(`relations() needs a table() for ${name}.`);
    }
    const own = {};
    added.set(name, own);
    related[name] = Object.hasOwn(builds, name) ? extended(table, own) : table;
  }
  for (const [name, build] of Object.entries(builds)) {
    const own = added.get(name);
    if (own === undefined) {
      throw unknownTable(name, related);
    }
    Object.assign(own, build(builderFor(name, related)));
  }
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each table was given the relations declared for it above.
  return related as never;
}

type Build = (builder: never) => Readonly<Record<string, AnyRelation>>;

function extended(table: AnyTable, own: Record<string, AnyRelation>): AnyTable {
  const meta = metaOf(table);
  Object.assign(own, meta.relations);
  return { ...table, [TABLE]: { ...meta, relations: own } };
}

function unknownTable(name: string, tables: Tables): Error {
  return new TypeError(
    `relations() was given no table ${name}, only ${Object.keys(tables).join(', ')}.`,
  );
}

function builderFor(name: string, tables: Tables): never {
  const named = (target: string): AnyTable => {
    if (!Object.hasOwn(tables, target)) {
      throw unknownTable(target, tables);
    }
    return tables[target];
  };
  const builder: unknown = {
    one: oneOf(tables[name], named),
    ...manyOf(tables[name], named),
  };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- RelationBuilder types what each table's function gets.
  return builder as never;
}

type Named = (name: string) => AnyTable;

function oneOf(table: AnyTable, named: Named): unknown {
  return (
    name: string,
    from: string,
    ...rest: [OneOptions?] | [string, OneOptions?]
  ): AnyRelation => {
    const target = named(name);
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

function manyOf(table: AnyTable, named: Named): object {
  return {
    many: (
      name: string,
      to: string,
      ...rest: [AnyOrder?] | [string, AnyOrder?]
    ): AnyRelation => {
      const target = named(name);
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
      name: string,
      linkName: string,
      { from, to, ...options }: Omit<Link, 'table'> & AnyOrder,
    ): AnyRelation => {
      const target = named(name);
      const link = named(linkName);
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
