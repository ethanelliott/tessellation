import type { SqlQuery } from '@tessellation/orm';

import type { OracleDatabase } from './database.js';
import { oracleCode, UNIQUE_BROKEN } from './errors.js';

export async function insertUnlessThere(
  db: OracleDatabase,
  insert: SqlQuery,
): Promise<boolean> {
  try {
    const { rowCount } = await db.autonomous(insert);
    return rowCount === 1;
  } catch (error) {
    if (oracleCode(error) === UNIQUE_BROKEN) {
      return false;
    }
    throw error;
  }
}
