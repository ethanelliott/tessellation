import type { ConfigValues, Provider, QueuesConfig } from '@tessellation/core';
import { provideQueueBackend } from '@tessellation/core/integration';

import { Database, type DatabaseDefinition } from '../definition.js';
import { OracleQueueBackend } from './oracle-queue-backend.js';

export interface QueuesOptions extends ConfigValues<typeof QueuesConfig> {
  /** The database that keeps the jobs. Defaults to `Database`. */
  database?: DatabaseDefinition;
}

/**
 * Keeps the jobs of `defineQueue()` in Oracle Database, in the table
 * `tessellation_jobs`, which it creates on start. Needs `provideDatabase()`,
 * listed before it. Settings are defaults that the `queues` config section
 * overrides.
 *
 * ```ts
 * providers: [
 *   provideDatabase(),
 *   provideQueues(),
 *   provideWorker({
 *     queue: Receipts,
 *     run: ({ data }) => inject(Mailer).sendReceipt(data.orderId),
 *   }),
 * ];
 * ```
 */
export function provideQueues({
  database = Database,
  ...settings
}: QueuesOptions = {}): Provider[] {
  return provideQueueBackend(() => new OracleQueueBackend(database), settings);
}
