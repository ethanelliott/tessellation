import { inject, InjectionToken, Tracer } from '@tessellation/core';
import { formatTraceparent } from '@tessellation/core/integration';

import { sql } from '../sql.js';
import type { JobStore } from './job-store.js';
import {
  JOB_ID,
  type JobOptions,
  type JobState,
  type NewJob,
  newJob,
  type RetryOptions,
  type StoredJob,
} from './job.js';
import { Queues } from './queues.js';

/** A queue of jobs with `Data` that return `Result`, in PostgreSQL. */
export class Queue<Data = unknown, Result = unknown> {
  private readonly store: JobStore = inject(Queues).store;
  private readonly tracer = inject(Tracer);

  constructor(
    readonly name: string,
    private readonly defaults: RetryOptions = {},
  ) {}

  /**
   * Adds a job and returns its id, or undefined when `key` names a job that
   * has not finished. In a transaction the job is added when it commits, and
   * not at all when it rolls back.
   *
   * ```ts
   * await db.transaction(async () => {
   *   const order = await db.from(orders).insert(values);
   *   await inject(Receipts).add({ orderId: order.id });
   * });
   * ```
   */
  async add(data: Data, options?: JobOptions): Promise<string | undefined> {
    const [id] = await this.addMany([{ ...options, data }]);
    return id;
  }

  /** Adds jobs in one query, and returns the ids of those it added. */
  async addMany(
    jobs: readonly (JobOptions & { readonly data: Data })[],
  ): Promise<string[]> {
    if (jobs.length === 0) {
      return [];
    }
    return this.tracer.span(
      `queue add ${this.name}`,
      async (span) => {
        span.setAttribute('messaging.system', 'postgresql');
        span.setAttribute('messaging.operation.type', 'send');
        span.setAttribute('messaging.destination.name', this.name);
        span.setAttribute('messaging.batch.message_count', jobs.length);
        const trace = this.tracer.enabled ? formatTraceparent(span) : undefined;
        return this.store.insert(this.name, this.prepared(jobs, trace));
      },
      { kind: 'producer' },
    );
  }

  /** The job with this id, until it is cleaned up. */
  async get(id: string): Promise<StoredJob<Data, Result> | undefined> {
    const job = JOB_ID.test(id)
      ? await this.store.find(this.name, id)
      : undefined;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the queue's own jobs hold the data they were added with and the results of its worker.
    return job as StoredJob<Data, Result> | undefined;
  }

  /** The jobs that failed for good, latest first. */
  async failed({ limit = 100 } = {}): Promise<StoredJob<Data, Result>[]> {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as in get().
    return (await this.store.failed(this.name, limit)) as StoredJob<
      Data,
      Result
    >[];
  }

  /** Runs a failed job again, with all its attempts. Returns whether it does. */
  async retry(id: string): Promise<boolean> {
    return (
      JOB_ID.test(id) &&
      (await this.store.retry(this.name, sql`id = ${id}`)) === 1
    );
  }

  /** Runs every failed job again, and returns how many. Of those with the same key, only the latest. */
  async retryFailed(): Promise<number> {
    return this.store.retry(
      this.name,
      sql`not exists (
        select 1 from tessellation_jobs as later
        where later.queue = job.queue and later.key = job.key
          and later.state = 'failed' and later.id > job.id
      )`,
    );
  }

  /** Removes a job, unless it is running, and the jobs still waiting for it. Returns whether it did. */
  async remove(id: string): Promise<boolean> {
    return JOB_ID.test(id) && this.store.remove(this.name, id);
  }

  /** How many jobs the queue has in each state. */
  async counts(): Promise<Record<JobState, number>> {
    const counts = {
      waiting: 0,
      ready: 0,
      delayed: 0,
      active: 0,
      done: 0,
      failed: 0,
    };
    for (const { state, count } of await this.store.counts(this.name)) {
      counts[state] = count;
    }
    return counts;
  }

  private prepared(
    jobs: readonly (JobOptions & { readonly data: Data })[],
    trace: string | undefined,
  ): NewJob[] {
    return jobs.map(({ data, ...options }) =>
      newJob(data, { ...this.defaults, ...options }, trace),
    );
  }
}

/** A queue token: `inject(Receipts)` returns its `Queue`. */
export interface QueueDefinition<
  Data = unknown,
  Result = unknown,
> extends InjectionToken<Queue<Data, Result>> {
  readonly queueName: string;
}

/**
 * Defines a queue. Inject it to add jobs. `options` are for every job that
 * does not set its own.
 *
 * ```ts
 * export const Receipts = defineQueue<{ orderId: string }>('receipts');
 * await inject(Receipts).add({ orderId });
 * ```
 */
export function defineQueue<Data = unknown, Result = unknown>(
  name: string,
  options: RetryOptions = {},
): QueueDefinition<Data, Result> {
  if (!/^[\w.-]+$/.test(name)) {
    throw new Error(
      `Invalid queue name "${name}": use letters, digits, "_", "." and "-".`,
    );
  }
  const token = new InjectionToken<Queue<Data, Result>>(`Queue(${name})`, {
    factory: () => new Queue<Data, Result>(name, options),
  });
  return Object.assign(token, { queueName: name });
}
