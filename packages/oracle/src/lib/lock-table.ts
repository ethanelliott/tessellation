import { inject, type Provider } from '@tessellation/core';
import {
  type LockBackend,
  type LockClaim,
  provideLockBackend,
} from '@tessellation/core/integration';
import type { SqlQuery } from '@tessellation/orm';

import { checkTableName, CreatedTable } from './created-table.js';
import type { OracleDatabase } from './database.js';
import { Database, type DatabaseDefinition } from './definition.js';
import { insertUnlessThere } from './insert-unless-there.js';
import { sql } from './sql.js';
import { inMs, NOW } from './time.js';

export interface LockTableOptions {
  /** The database that holds the table. Defaults to `Database`. */
  database?: DatabaseDefinition;
  /** The table that holds the locks. Defaults to `tessellation_locks`. */
  table?: string;
}

const COLUMNS = `
  name varchar2(1000 char) primary key,
  holder varchar2(64) not null,
  locked_until timestamp with local time zone not null
`;

/**
 * The `oracle` lock backend: with `locks.backend: oracle`, the locks of
 * core's `Locks` are rows of a table, made when first used. They don't take
 * part in transactions. Needs `provideDatabase()`.
 */
export function provideLockTable({
  database = Database,
  table = 'tessellation_locks',
}: LockTableOptions = {}): Provider {
  checkTableName('provideLockTable()', table);
  return provideLockBackend('oracle', () => {
    const db = inject(database);
    return new OracleLockBackend(db, new CreatedTable(db, table, COLUMNS));
  });
}

class OracleLockBackend implements LockBackend {
  constructor(
    private readonly db: OracleDatabase,
    private readonly table: CreatedTable,
  ) {}

  async acquire(name: string, { holder, ttlMs }: LockClaim): Promise<boolean> {
    await this.table.ready();
    const taken = await this.changed(sql`
      update ${this.table.name}
      set holder = ${holder}, locked_until = ${inMs(ttlMs)}
      where name = ${name} and locked_until <= ${NOW}`);
    return (
      taken ||
      insertUnlessThere(
        this.db,
        sql`insert into ${this.table.name} (name, holder, locked_until)
          select ${name}, ${holder}, ${inMs(ttlMs)} from dual
          where not exists (select 1 from ${this.table.name} where name = ${name})`,
      )
    );
  }

  async renew(name: string, { holder, ttlMs }: LockClaim): Promise<boolean> {
    return this.changed(sql`
      update ${this.table.name} set locked_until = ${inMs(ttlMs)}
      where name = ${name} and holder = ${holder}`);
  }

  async release(name: string, holder: string): Promise<void> {
    await this.changed(sql`
      delete from ${this.table.name} where name = ${name} and holder = ${holder}`);
  }

  private async changed(query: SqlQuery): Promise<boolean> {
    const { rowCount } = await this.db.autonomous(query);
    return rowCount === 1;
  }
}
