import { inject, InjectionToken, type Span, Tracer } from '@tessellation/core';
import {
  checkJobData,
  dependsOn,
  formatTraceparent,
} from '@tessellation/core/integration';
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

/** A BullMQ `Queue` of jobs with `Data` that return `Result`. */
export type TypedQueue<Data = unknown, Result = unknown> = Queue<
  Data,
  Result,
  string,
  Data,
  Result,
  string
>;

/** A queue token: `inject(EmailQueue)` returns its BullMQ `Queue`. */
export interface QueueDefinition<
  Data = unknown,
  Result = unknown,
> extends InjectionToken<TypedQueue<Data, Result>> {
  readonly queueName: string;
  readonly options: QueueDefinitionOptions;
}

/**
 * Defines a queue. Inject it to add jobs.
 *
 * ```ts
 * export const EmailQueue = defineQueue<{ to: string }>('emails');
 * await inject(EmailQueue).add('welcome', { to });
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
          new TracedQueue<Data, Result>(
            { queueName: name, keyName: bullmq.keyName(name) },
            tracer,
            {
              connection: bullmq.redis,
              prefix: bullmq.prefix,
              ...(options.defaultJobOptions === undefined
                ? {}
                : { defaultJobOptions: options.defaultJobOptions }),
            },
          ),
      );
    },
  });
  return dependsOn(Object.assign(token, { queueName: name, options }), BullMQ);
}

interface QueueNames {
  readonly queueName: string;
  readonly keyName: string;
}

class TracedQueue<Data, Result> extends Queue<
  Data,
  Result,
  string,
  Data,
  Result,
  string
> {
  private readonly queueName: string;

  constructor(
    names: QueueNames,
    private readonly tracer: Tracer,
    options: QueueOptions,
  ) {
    super(names.keyName, options);
    this.queueName = names.queueName;
  }

  protected override addJob(
    name: string,
    data: Data,
    opts?: JobsOptions,
  ): Promise<Job<Data, Result>> {
    checkJobData(data);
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
  ): Promise<Job<Data, Result>[]> {
    for (const { data } of jobs) {
      checkJobData(data);
    }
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

  private withTrace(
    span: Span,
    opts: JobsOptions | undefined,
  ): JobsOptions | undefined {
    if (!this.tracer.enabled || opts?.telemetry?.metadata !== undefined) {
      return opts;
    }
    return {
      ...opts,
      telemetry: { ...opts?.telemetry, metadata: formatTraceparent(span) },
    };
  }
}
