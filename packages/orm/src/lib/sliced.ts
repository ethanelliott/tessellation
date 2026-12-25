import type { QueryDialect, RowSlice, SqlFragment } from './dialect.js';

export function sliced<Q extends SqlFragment>(
  dialect: QueryDialect<Q>,
  query: Q,
  rows: RowSlice,
): Q {
  const { sql } = dialect;
  const limit =
    rows.limit === undefined ? undefined : count(rows.limit, 'limit');
  const offset =
    rows.offset === undefined ? undefined : count(rows.offset, 'offset');
  if (dialect.slice !== undefined) {
    return dialect.slice(query, { ...rows, limit, offset });
  }
  const most =
    limit === undefined
      ? sql.unsafe(dialect.noLimit)
      : (dialect.limit?.(limit) ?? sql`${limit}`);
  return offset === undefined
    ? sql`${query} limit ${most}`
    : sql`${query} limit ${most} offset ${offset}`;
}

function count(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(
      `${name} must be a whole number of 0 or more, not ${value}.`,
    );
  }
  return value;
}
