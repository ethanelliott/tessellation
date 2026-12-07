import type { Column } from './columns.js';
import {
  type AnyTable,
  columnOf,
  type ColumnsOf,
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

export interface RelationBuilder<T extends AnyTable> {
  /** The row `from` (a column of this table) points to: the target's primary key, or its column `to`. */
  one: <Target extends AnyTable, K extends KeyOf<T>>(
    target: Target,
    from: K,
    to?: KeyOf<Target>,
  ) => One<Target, NullOf<ColumnsOf<T>[K]>>;
  /** The rows whose `to` (a column of the target) points to this row's primary key, or its column `from`. */
  many: <Target extends AnyTable>(
    target: Target,
    to: KeyOf<Target>,
    from?: KeyOf<T>,
  ) => Many<Target>;
}

/**
 * Adds relations to a table, for `find({ with })`. Returns the table with
 * them; define tables first, then relations, so each can name the others.
 *
 * ```ts
 * export const recipes = relations(recipeTable, (r) => ({
 *   author: r.one(users, 'authorId'),
 *   steps: r.many(steps, 'recipeId'),
 * }));
 * ```
 */
export function relations<T extends AnyTable, const R extends Relations>(
  table: T,
  build: (builder: RelationBuilder<T>) => R,
): Table<ColumnsOf<T>, R> {
  const defined = build({
    one: (target, from, to) => {
      columnOf(table, from);
      return {
        kind: 'one',
        target,
        from,
        to: to ?? soleKey(target),
      };
    },
    many: (target, to, from) => {
      columnOf(target, to);
      return { kind: 'many', target, from: from ?? soleKey(table), to };
    },
  });
  const meta = metaOf(table);
  const related: unknown = {
    ...table,
    [TABLE]: { ...meta, relations: { ...meta.relations, ...defined } },
  };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the same columns, with the relations typed.
  return related as Table<ColumnsOf<T>, R>;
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
