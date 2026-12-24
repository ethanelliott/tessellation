import { inject, type Provider } from '@tessellation/core';
import {
  type LockBackend,
  type LockClaim,
  provideLockBackend,
} from '@tessellation/core/integration';
import type pg from 'pg';

import { CreatedTable } from './created-table.js';
import { Database, type DatabaseDefinition } from './definition.js';

export interface LockTableOptions {
  /** The database that holds the table. Defaults to `Database`. */
  database?: DatabaseDefinition;
  /** The table that holds the locks. Defaults to `tessellation_locks`. */
  table?: string;
}

const COLUMNS = `
  name text primary key,
  holder text not null,
  locked_until timestamptz not null
`;
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

/**
 * The `postgres` lock backend: with `locks.backend: postgres`, the locks of
 * core's `Locks` are rows of a table, made when first used. They don't take
 * part in transactions. Needs `provideDatabase()`.
 */
export function provideLockTable({
  database = Database,
  table = 'tessellation_locks',
}: LockTableOptions = {}): Provider {
  if (!IDENTIFIER.test(table)) {
    throw new Error(
      `provideLockTable() needs a lowercase table name, not ${JSON.stringify(table)}.`,
    );
  }
  return provideLockBackend('postgres', () => {
    const { pool } = inject(database);
    return new PostgresLockBackend(
      pool,
      new CreatedTable(pool, table, COLUMNS),
    );
  });
}

class PostgresLockBackend implements LockBackend {
  constructor(
    private readonly pool: pg.Pool,
    private readonly table: CreatedTable,
  ) {}

  async acquire(name: string, { holder, ttlMs }: LockClaim): Promise<boolean> {
    await this.table.ready();
    const { rowCount } = await this.pool.query({
      text: `insert into ${this.table.name} as lock (name, holder, locked_until)
        values ($1, $2, clock_timestamp() + make_interval(secs => $3))
        on conflict (name) do update
          set holder = excluded.holder, locked_until = excluded.locked_until
          where lock.locked_until <= clock_timestamp()`,
      values: [name, holder, ttlMs / 1000],
    });
    return rowCount === 1;
  }

  async renew(name: string, { holder, ttlMs }: LockClaim): Promise<boolean> {
    const { rowCount } = await this.pool.query({
      text: `update ${this.table.name}
        set locked_until = clock_timestamp() + make_interval(secs => $3)
        where name = $1 and holder = $2`,
      values: [name, holder, ttlMs / 1000],
    });
    return rowCount === 1;
  }

  async release(name: string, holder: string): Promise<void> {
    await this.pool.query({
      text: `delete from ${this.table.name} where name = $1 and holder = $2`,
      values: [name, holder],
    });
  }
}
