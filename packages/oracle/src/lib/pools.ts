import { inject, InjectionToken, MetricsRegistry } from '@tessellation/core';

import type { Connections } from './connections.js';

interface PooledDatabase {
  readonly name: string;
  readonly connections: Connections;
}

export const POOLS = new InjectionToken<Set<PooledDatabase>>('ORACLE_POOLS', {
  factory: () => {
    const pools = new Set<PooledDatabase>();
    inject(MetricsRegistry).gauge(
      'db_pool_connections',
      'Pool connections by database and state.',
      {
        labels: ['database', 'state'],
        collect: (gauge) => {
          for (const { name, connections } of pools) {
            for (const [state, count] of Object.entries<number>({
              ...connections.use,
            })) {
              gauge.set(count, { database: name, state });
            }
          }
        },
      },
    );
    return pools;
  },
});
