import {
  formatTraceparent,
  inject,
  InjectionToken,
  type Span,
  Tracer,
} from '@tessellation/core';
import {
  type BulkJobOptions,
  type DefaultJobOptions,
  type Job,
  type JobsOptions,
  Queue,
  type QueueOptions,
} from 'bullmq';

import { BullMQ } from './bullmq.js';

export interface QueueDefinitionOptions {
  /** Options for every job added to the queue, such as `attempts` and `backoff`. */
  defaultJobOptions?: DefaultJobOptions;
}

/**
 * A BullMQ `Queue` of jobs with `Data` that return `Result`. BullMQ's own
 * type parameters are spelled out so they stay exact for generic `Data`.
 */
export type TypedQueue<Data = unknown, Result = unknown> = Queue<
  Data,
  Result,
  string,
  Data,
  Result,
  string
>;

/**
 * A queue, defined once and injected wherever jobs are added or processed:
 * `inject(EmailQueue)` returns its BullMQ `Queue`.
 */
export interface QueueDefinition<
  Data = unknown,
  Result = unknown,
> extends InjectionToken<TypedQueue<Data, Result>> {
  readonly queueName: string;
  readonly options: QueueDefinitionOptions;
}

/**
 * Defines a queue. Inject it to add jobs; `provideWorker()` processes them.
 * Needs `provideBullMQ()`.
 *
 * ```ts
 * export const EmailQueue = defineQueue<{ to: string; subject: string }>(
 *   'emails',
 *   { defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 1000 } } },
 * );
 *
 * await inject(EmailQueue).add('welcome', { to, subject: 'Welcome!' });
 * ```
 */
export function defineQueue<Data = unknown, Result = unknown>(
  name: string,
  options: QueueDefinitionOptions = {},
): QueueDefinition<Data, Result> {
  if (!/^[^\s:{}]+$/.test(name)) {
    throw new Error(
      `Invalid queue name "${name}": use letters, digits, - or _, without spaces, colons or braces.`,
    );
  }
  const token = new InjectionToken<TypedQueue<Data, Result>>(`Queue(${name})`, {
    factory: () => {
      const bullmq = inject(BullMQ);
      const tracer = inject(Tracer);
      return bullmq.queue(
        name,
        () =>
          new TracedQueue<Data, Result>(name, tracer, bullmq.keyName(name), {
            connection: bullmq.redis,
            prefix: bullmq.prefix,
            ...(options.defaultJobOptions === undefined
              ? {}
              : { defaultJobOptions: options.defaultJobOptions }),
          }),
      );
    },
  });
  return Object.assign(token, { queueName: name, options });
}

/**
 * Adds jobs in a producer span and records the span's `traceparent` on the
 * job, so the worker's span continues the trace.
 */
class TracedQueue<Data, Result> extends Queue<
  Data,
  Result,
  string,
  Data,
  Result,
  string
> {
  constructor(
    private readonly queueName: string,
    private readonly tracer: Tracer,
    keyName: string,
    options: QueueOptions,
  ) {
    super(keyName, options);
  }

  protected override addJob(
    name: string,
    data: Data,
    opts?: JobsOptions,
  ): Promise<Job<Data, Result, string>> {
    return this.tracer.span(
      `queue add ${this.queueName}`,
      async (span) => {
        this.describe(span, name);
        const job = await super.addJob(name, data, this.withTrace(span, opts));
        if (job.id !== undefined) {
          span.setAttribute('messaging.message.id', job.id);
        }
        return job;
      },
      { kind: 'producer' },
    );
  }

  override addBulk(
    jobs: { name: string; data: Data; opts?: BulkJobOptions }[],
  ): Promise<Job<Data, Result, string>[]> {
    return this.tracer.span(
      `queue add ${this.queueName}`,
      (span) => {
        this.describe(span, undefined);
        span.setAttribute('messaging.batch.message_count', jobs.length);
        return super.addBulk(
          jobs.map((job) => ({ ...job, opts: this.withTrace(span, job.opts) })),
        );
      },
      { kind: 'producer' },
    );
  }

  private describe(span: Span, jobName: string | undefined): void {
    span.setAttribute('messaging.system', 'bullmq');
    span.setAttribute('messaging.operation.type', 'send');
    span.setAttribute('messaging.destination.name', this.queueName);
    if (jobName !== undefined) {
      span.setAttribute('bullmq.job.name', jobName);
    }
  }

  private withTrace<O extends JobsOptions>(
    span: Span,
    opts: O | undefined,
  ): O | undefined {
    if (!this.tracer.enabled || opts?.telemetry?.metadata !== undefined) {
      return opts;
    }
    return {
      ...opts,
      telemetry: { ...opts?.telemetry, metadata: formatTraceparent(span) },
    } as O;
  }
}
