import type { SqlFragment } from './dialect.js';
import { checkConditions } from './names-rows.js';
import { columnName, columnOf, metaOf, scopeOf } from './table.js';
import { compileWhere, type Scope } from './where.js';

export function compileRows<Q extends SqlFragment>(
  where: Readonly<Record<string, unknown>> | undefined,
  scope: Scope<Q>,
): Q | undefined {
  checkConditions(where);
  const { sql } = scope.dialect;
  const { deletedAt } = metaOf(scope.table);
  const limits = metaOf(scope.table).scoped.length > 0;
  const wanted = limits ? { and: [where ?? {}, scopeOf(scope.table)] } : where;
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
