import type { Logger } from '@tessellation/core';
import type pg from 'pg';

import { connectTo, wasInterrupted } from './interruption.js';

const REST = 10_000;

const WRITES: ReadonlySet<string> = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'TRUNCATE',
  'CREATE',
  'ALTER',
  'DROP',
]);

export interface NamedPool {
  readonly name: string;
  readonly pool: pg.Pool;
}

export interface Connection {
  readonly name: string;
  readonly client: pg.PoolClient;
}

interface Replica extends NamedPool {
  restUntil: number;
}

export class Replicas {
  private readonly replicas: readonly Replica[];
  private next = 0;

  constructor(
    private readonly primary: NamedPool,
    pools: readonly NamedPool[],
    private readonly log: Logger,
  ) {
    this.replicas = pools.map(({ name, pool }) => ({
      name,
      pool,
      restUntil: 0,
    }));
  }

  async connect(): Promise<Connection> {
    for (const replica of this.inTurn()) {
      const now = Date.now();
      if (replica.restUntil > now) {
        continue;
      }
      if (replica.restUntil > 0) {
        replica.restUntil = now + REST;
      }
      try {
        const client = await connectTo(replica.pool);
        replica.restUntil = 0;
        return { name: replica.name, client };
      } catch (error) {
        if (wasInterrupted(error)) {
          throw error;
        }
        replica.restUntil = Date.now() + REST;
        this.log.warn('Could not connect to a replica; reading elsewhere', {
          replica: replica.name,
          err: error,
        });
      }
    }
    const { name, pool } = this.primary;
    return { name, client: await connectTo(pool) };
  }

  async end(): Promise<void> {
    await Promise.all(this.replicas.map(({ pool }) => pool.end()));
  }

  private inTurn(): Replica[] {
    const first = this.next;
    this.next = (first + 1) % Math.max(1, this.replicas.length);
    return [...this.replicas.slice(first), ...this.replicas.slice(0, first)];
  }
}

export function refuseWrite(operation: string): void {
  if (WRITES.has(operation)) {
    throw new TypeError(
      `onReplica() only reads: run the ${operation} outside it, or in a transaction().`,
    );
  }
}
