import type { SqlQuery } from '@tessellation/orm';
import { createSqlTag, type SqlTag } from '@tessellation/orm/dialect';

import { Returned, type ValueKind } from './binds.js';
import { quote } from './names.js';

const tag = createSqlTag((position) => `:${position}`);

/**
 * Builds a parameterized query with `:1`, `:2`, ... placeholders. Values
 * become parameters; `sql` fragments are embedded. `sql.identifier()` takes
 * names as SQL without quotes does: `customer_id` is Oracle's `CUSTOMER_ID`.
 *
 * ```ts
 * sql`select * from projects where ${sql`owner = ${ownerId}`} fetch first ${limit} rows only`;
 * ```
 */
export const sql: SqlTag<SqlQuery> = Object.assign(
  (strings: TemplateStringsArray, ...values: unknown[]) =>
    tag(strings, ...values),
  {
    identifier: (name: string) => tag.unsafe(quote(name)),
    join: tag.join,
    unsafe: tag.unsafe,
  },
);

/**
 * What a write returns, as the query's rows: the columns to read, and as
 * what. Put it at the end of an `insert`, `update`, `delete` or `merge`.
 * `digits` reads a number as text, for one too long for JavaScript's.
 *
 * ```ts
 * const project = await db.one<{ id: number }>(
 *   sql`insert into projects (name) values (${name}) ${returning({ id: 'number' })}`,
 * );
 * ```
 */
export function returning(
  columns: Readonly<Record<string, ValueKind>>,
): SqlQuery {
  const entries = Object.entries(columns);
  if (entries.length === 0) {
    throw new TypeError('returning() needs a column to return.');
  }
  return returningInto(
    entries.map(([name, kind]) => ({
      name,
      identifier: sql.identifier(name),
      kind,
    })),
  );
}

/**
 * A parameter that a procedure or a PL/SQL block sets. The query's one row has
 * its value as `name`, read as `kind`. `rows` reads a cursor's rows.
 *
 * ```ts
 * const invoice = await db.one<{ total: number }>(
 *   sql`begin billing.close(${orderId}, ${out('total', 'number')}); end;`,
 * );
 * ```
 */
export function out(name: string, kind: ValueKind | 'rows'): SqlQuery {
  return sql`${new Returned(name, kind)}`;
}

export function returningInto(
  columns: readonly {
    readonly name: string;
    readonly identifier: SqlQuery;
    readonly kind: ValueKind;
  }[],
): SqlQuery {
  return sql`returning ${sql.join(columns.map(({ identifier }) => identifier))} into ${sql.join(columns.map(({ name, kind }) => sql`${new Returned(name, kind)}`))}`;
}
