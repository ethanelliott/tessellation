import {
  inject,
  InjectionToken,
  type Logger,
  MetricsRegistry,
} from '@tessellation/core';
import pg from 'pg';

interface PooledDatabase {
  readonly name: string;
  readonly pool: pg.Pool;
}

const POOLS = new InjectionToken<Set<PooledDatabase>>('POSTGRES_POOLS', {
  factory: () => {
    const pools = new Set<PooledDatabase>();
    inject(MetricsRegistry).gauge(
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

export function openPool(
  name: string,
  options: pg.PoolConfig,
  log: Logger,
): pg.Pool {
  const pool = new pg.Pool(options);
  pool.on('error', (error) => {
    log.error('Idle connection failed', { database: name, err: error });
  });
  const failed = (error: Error): void => {
    log.warn('Connection in use failed', { database: name, err: error });
  };
  pool.on('acquire', (client) => client.on('error', failed));
  pool.on('release', (_error, client) => client.off('error', failed));
  inject(POOLS).add({ name, pool });
  return pool;
}
