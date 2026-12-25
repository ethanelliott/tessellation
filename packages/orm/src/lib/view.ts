import type { GeneratedColumn } from './columns.js';
import {
  type Columns,
  metaOf,
  type Table,
  table,
  TABLE,
  type TableOptions,
} from './table.js';

/** A view defined with `view()`: read like a table, and never written. */
export type View<C extends Columns = Columns> = Table<{
  [K in keyof C]: C[K] & GeneratedColumn;
}>;

export interface ViewOptions<C extends Columns> extends Pick<
  TableOptions<C>,
  'casing' | 'indexes' | 'primaryKey'
> {
  /** The query, in SQL. Its columns have the names of the view's in the database. */
  as: string;
  /** Keep the rows on disk until `Repository.refresh()` reads them again. PostgreSQL only. */
  materialized?: boolean;
}

/**
 * Defines a view: a query to read as if it were a table, which migrations
 * create. Mark what tells its rows apart with `primaryKey()`, which `page()`
 * and relations use.
 *
 * ```ts
 * export const customerTotals = view(
 *   'customer_totals',
 *   { customerId: integer().primaryKey(), orders: integer() },
 *   { as: 'select customer_id, count(*) as orders from orders group by customer_id' },
 * );
 * await db.from(customerTotals).find({ where: { orders: gt(10) } });
 * ```
 */
export function view<const C extends Columns>(
  name: string,
  columns: C,
  { as: query, materialized = false, ...options }: ViewOptions<C>,
): View<C> {
  if (options.indexes !== undefined && !materialized) {
    throw new TypeError(`Only a materialized view has indexes, not ${name}.`);
  }
  const defined = table(name, columns, options);
  const viewed: unknown = {
    ...defined,
    [TABLE]: {
      ...metaOf(defined),
      view: { query: query.trim(), materialized },
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the same columns, marked in their types as read only.
  return viewed as View<C>;
}
