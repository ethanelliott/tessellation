import { inject, InjectionToken, METRICS } from '@tessellation/core';
import type pg from 'pg';

interface PooledDatabase {
  readonly name: string;
  readonly pool: pg.Pool;
}

export const POOLS = new InjectionToken<Set<PooledDatabase>>('POSTGRES_POOLS', {
  factory: () => {
    const pools = new Set<PooledDatabase>();
    inject(METRICS, { optional: true })?.gauge(
      'db_pool_connections',
      'Pool connections by database and state.',
      {
        labels: ['database', 'state'],
        collect: (gauge) => {
          for (const { name, pool } of pools) {
            gauge.set(pool.totalCount - pool.idleCount, {
              database: name,
              state: 'busy',
            });
            gauge.set(pool.idleCount, { database: name, state: 'idle' });
            gauge.set(pool.waitingCount, { database: name, state: 'waiting' });
          }
        },
      },
    );
    return pools;
  },
});
