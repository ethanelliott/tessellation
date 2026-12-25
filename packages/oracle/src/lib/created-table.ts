import type { SqlQuery } from '@tessellation/orm';

import type { OracleDatabase } from './database.js';
import { sql } from './sql.js';

const IDENTIFIER = /^[a-z][a-z0-9_]*$/;

export function checkTableName(option: string, name: string): void {
  if (!IDENTIFIER.test(name)) {
    throw new Error(
      `${option} needs a lowercase table name, not ${JSON.stringify(name)}.`,
    );
  }
}

export class CreatedTable {
  private creating: Promise<void> | undefined;
  readonly name: SqlQuery;

  constructor(
    private readonly db: OracleDatabase,
    private readonly table: string,
    private readonly columns: string,
  ) {
    this.name = sql.identifier(table);
  }

  async ready(): Promise<void> {
    const { db, table, columns } = this;
    this.creating ??= db.createTables(table, [
      `create table if not exists ${table} (${columns})`,
    ]);
    try {
      await this.creating;
    } catch (error) {
      this.creating = undefined;
      throw error;
    }
  }
}
