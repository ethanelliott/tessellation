import type { SqlFragment } from './dialect.js';
import { settleWhere } from './settle-where.js';
import { columnName, columnOf, metaOf, scopeOf } from './table.js';
import { compileWhere, type Scope } from './where.js';

export function compileRows<Q extends SqlFragment>(
  where: Readonly<Record<string, unknown>> | undefined,
  scope: Scope<Q>,
): Q | undefined {
  const settled =
    where === undefined ? undefined : settleWhere(where, scope.table);
  const { sql } = scope.dialect;
  const { deletedAt } = metaOf(scope.table);
  const limits = metaOf(scope.table).scoped.length > 0;
  const wanted = limits
    ? { and: [settled ?? {}, scopeOf(scope.table)] }
    : settled;
  const condition =
    wanted === undefined ? undefined : compileWhere(wanted, scope);
  if (deletedAt === undefined || scope.withDeleted) {
    return condition;
  }
  const column = sql.identifier(columnName(columnOf(scope.table, deletedAt)));
  return condition === undefined
    ? sql`${column} is null`
    : sql`${condition} and ${column} is null`;
}
