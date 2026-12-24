import {
  type ConfigValues,
  type Gauge,
  inject,
  Logger,
  MetricsRegistry,
  onStart,
  provide,
  provideConfig,
  type Provider,
} from '@tessellation/core';
import { randomHex } from '@tessellation/core/integration';

import { Batcher } from '../batcher.js';
import type { PostgresDatabase } from '../database.js';
import { Database, type DatabaseDefinition } from '../definition.js';
import { type Listener, Listeners } from '../listener.js';
import { QueuesConfig } from './config.js';
import { CHANNEL, JobStore, WAITING_CHANNEL } from './job-store.js';
import { createJobsTable } from './schema.js';

export class Queues implements AsyncDisposable {
  readonly settings = inject(QueuesConfig);
  readonly store: JobStore;
  private readonly db: PostgresDatabase;
  private readonly listeners = inject(Listeners);
  private readonly log = inject(Logger).child('queues');
  private tending: NodeJS.Timeout | undefined;
  private tended: Promise<void> = Promise.resolve();

  constructor(private readonly database: DatabaseDefinition) {
    this.db = inject(database);
    if (this.settings.lockDuration < 1000) {
      throw new Error('queues.lockDuration has to be at least 1s.');
    }
    this.store = new JobStore(this.db, randomHex(16), this.settings);
    inject(MetricsRegistry).gauge(
      'postgres_queue_jobs',
      'Unfinished and failed jobs in each queue by state. The same on every instance: aggregate with max, not sum.',
      { labels: ['queue', 'state'], collect: (gauge) => this.count(gauge) },
    );
  }

  async start(): Promise<void> {
    await createJobsTable(this.db.pool);
    if (this.settings.workers) {
      this.tending = setInterval(() => {
        this.tended = this.tended.then(() => this.tend());
      }, this.settings.lockDuration / 2);
      this.watchWaiting();
    }
  }

  transaction<R>(fn: () => Promise<R>): Promise<R> {
    return this.db.transaction(fn);
  }

  onAdded(queue: string, wake: () => void): () => void {
    if (!this.settings.notify) {
      return () => undefined;
    }
    return this.listener().subscribe({
      channel: CHANNEL,
      receive: (added) => {
        if (added === queue) {
          wake();
        }
      },
      connected: wake,
    });
  }

  async [Symbol.asyncDispose](): Promise<void> {
    clearInterval(this.tending);
    await this.tended;
  }

  private watchWaiting(): void {
    if (!this.settings.notify) {
      return;
    }
    const added = new Batcher<string>((jobs) => this.store.releaseIfDone(jobs));
    this.listener().subscribe({
      channel: WAITING_CHANNEL,
      receive: (id) => {
        added.add(id).catch((error: unknown) => {
          this.log.warn('Could not look at a waiting job', {
            jobId: id,
            err: error,
          });
        });
      },
    });
  }

  private listener(): Listener {
    return this.listeners.for(this.database, this.db.pool.options);
  }

  private async tend(): Promise<void> {
    try {
      for (const { id, queue, state } of await this.store.rescue()) {
        this.log.warn('A worker stopped responding; took its job back', {
          queue,
          jobId: id,
          willRetry: state === 'ready',
        });
      }
      await this.store.releaseEvery();
      await this.clean('done', this.settings.keepDone);
      await this.clean('failed', this.settings.keepFailed);
    } catch (error) {
      this.log.warn('Could not look after the queues', { err: error });
    }
  }

  private async clean(state: 'done' | 'failed', keep: number): Promise<void> {
    let more = true;
    while (more) {
      more = await this.store.clean(state, keep);
    }
  }

  private async count(gauge: Gauge): Promise<void> {
    const counts = await this.store.unfinished();
    gauge.reset();
    for (const { queue, state, count } of counts) {
      gauge.set(count, { queue, state });
    }
  }
}

export interface QueuesOptions extends ConfigValues<typeof QueuesConfig> {
  /** The database that keeps the jobs. Defaults to `Database`. */
  database?: DatabaseDefinition;
}

/**
 * Job queues in PostgreSQL, without Redis, in the table `tessellation_jobs`,
 * which it creates on start. Needs `provideDatabase()`, listed before it.
 * Settings are defaults that the `queues` config section overrides.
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
  return [
    provideConfig(QueuesConfig, settings),
    provide(Queues, { useFactory: () => new Queues(database) }),
    onStart(async () => {
      await inject(Queues).start();
      return undefined;
    }),
  ];
}
