import { dependsOn } from '../di/depends-on.js';
import { inject } from '../di/inject.js';
import { InjectionToken } from '../di/token.js';
import { formatTraceparent, Tracer } from '../tracing/tracing.js';
import type { Json } from '../util/json-type.js';
import type { JobEvent } from './job-event.js';
import {
  JOB_ID,
  type JobOptions,
  type JobState,
  type JobStep,
  type NewJob,
  newJob,
  type RetryOptions,
  type StoredJob,
} from './job.js';
import type { JobReference } from './queue-backend.js';
import { Queues } from './queues.js';

/** A queue of jobs with `Data` that return `Result`, in the application's database. */
export class Queue<Data = unknown, Result = unknown> {
  private readonly backend = inject(Queues).backend;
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
        span.setAttribute('messaging.system', this.backend.system);
        span.setAttribute('messaging.operation.type', 'send');
        span.setAttribute('messaging.destination.name', this.name);
        span.setAttribute('messaging.batch.message_count', jobs.length);
        const trace = this.tracer.enabled ? formatTraceparent(span) : undefined;
        return this.backend.insert(this.name, this.prepared(jobs, trace));
      },
      { kind: 'producer' },
    );
  }

  /** The job with this id, until it is cleaned up. */
  async get(
    id: string,
  ): Promise<StoredJob<Json<Data>, Json<Result>> | undefined> {
    const job = JOB_ID.test(id)
      ? await this.backend.find(this.name, id)
      : undefined;
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the queue's own jobs hold the data they were added with and the results of its worker.
    return job as StoredJob<Json<Data>, Json<Result>> | undefined;
  }

  /** The jobs that failed for good, latest first. */
  async failed({ limit = 100 } = {}): Promise<
    StoredJob<Json<Data>, Json<Result>>[]
  > {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- as in get().
    return (await this.backend.failed(this.name, limit)) as StoredJob<
      Json<Data>,
      Json<Result>
    >[];
  }

  /** Runs a failed job again, with all its attempts. Returns whether it does. */
  async retry(id: string): Promise<boolean> {
    return JOB_ID.test(id) && (await this.backend.retry(this.name, id)) === 1;
  }

  /** Runs every failed job again, and returns how many. Of those with the same key, only the latest. */
  async retryFailed(): Promise<number> {
    return this.backend.retry(this.name);
  }

  /** Removes a job, unless it is running, and the jobs still waiting for it. Returns whether it did. */
  async remove(id: string): Promise<boolean> {
    return JOB_ID.test(id) && this.backend.remove(this.name, id);
  }

  /**
   * Sends an event to a job that is not done, whether it waits for it yet or
   * not. Name the job by its id or its `key`. Returns false without such a
   * job. In a transaction the event is sent when it commits.
   *
   * ```ts
   * await inject(Orders).emit({ key: order.id }, Paid, { amount: 20 });
   * ```
   */
  async emit<T>(
    job: string | { readonly key: string },
    event: JobEvent<T>,
    ...[value]: undefined extends T ? [value?: T] : [value: T]
  ): Promise<boolean> {
    const reference = referenceTo(job);
    return (
      reference !== undefined &&
      this.backend.steps.emit(this.name, reference, {
        name: event.name,
        value: JSON.stringify(value),
      })
    );
  }

  /** Fails an unfinished job for good. The `signal` of one that is running aborts soon after. Returns whether it did. */
  async cancel(job: string | { readonly key: string }): Promise<boolean> {
    const reference = referenceTo(job);
    return reference !== undefined && this.backend.cancel(this.name, reference);
  }

  /** What a job did so far with `step()`, `sleep()` and `waitFor()`, and the events sent to it, in order. */
  async steps(id: string): Promise<JobStep[]> {
    const steps = JOB_ID.test(id) ? await this.backend.steps.list(id) : [];
    return steps.map(({ kind, name, value, savedAt }) => ({
      kind,
      name,
      value: parsed(value),
      savedAt,
    }));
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
    for (const { state, count } of await this.backend.counts(this.name)) {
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

function parsed(json: string | null): unknown {
  return json === null ? null : JSON.parse(json);
}

function referenceTo(
  job: string | { readonly key: string },
): JobReference | undefined {
  if (typeof job !== 'string') {
    return job;
  }
  return JOB_ID.test(job) ? { id: job } : undefined;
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
  return dependsOn(Object.assign(token, { queueName: name }), Queues);
}
