import type { SqlFragment } from './dialect.js';
import { columnName, columnOf, metaOf } from './table.js';
import { compileWhere, type Scope } from './where.js';

export function compileRows<Q extends SqlFragment>(
  where: Readonly<Record<string, unknown>> | undefined,
  scope: Scope<Q>,
): Q | undefined {
  const { sql } = scope.dialect;
  const { deletedAt } = metaOf(scope.table);
  const condition =
    where === undefined ? undefined : compileWhere(where, scope);
  if (deletedAt === undefined || scope.withDeleted) {
    return condition;
  }
  const column = sql.identifier(columnName(columnOf(scope.table, deletedAt)));
  return condition === undefined
    ? sql`${column} is null`
    : sql`${condition} and ${column} is null`;
}
