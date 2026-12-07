import { createSqlTag } from '@tessellation/orm/dialect';

/**
 * Builds a parameterized query with `$1`, `$2`, ... placeholders. Values
 * become parameters; `sql` fragments are embedded.
 *
 * ```ts
 * sql`select * from projects where ${sql`owner = ${ownerId}`} limit ${limit}`;
 * ```
 */
export const sql = createSqlTag((position) => `$${position}`);
