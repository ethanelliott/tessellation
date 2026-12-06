import {
  type Histogram,
  inject,
  Injector,
  Logger,
  METRICS,
  onShutdown,
  onStart,
  parseTraceparent,
  type Provider,
  runInInjectionContext,
  type Span,
  Tracer,
  withLogFields,
} from '@tessellation/core';
import {
  type WorkerOptions as BullMQWorkerOptions,
  type Job,
  UnrecoverableError,
  Worker,
} from 'bullmq';
import type { Redis } from 'ioredis';

import { BullMQ } from './bullmq.js';
import type { QueueDefinition } from './queue.js';

export interface WorkerContext {
  /** Aborted when the job is cancelled. */
  readonly signal: AbortSignal;
}

/** Processes one job in the injection context. Throw to fail the attempt. */
export type JobProcessor<Data, Result> = (
  job: Job<Data, Result>,
  context: WorkerContext,
) => Result | Promise<Result>;

/** BullMQ worker options that apply per worker. */
export type WorkerOptions = Pick<
  BullMQWorkerOptions,
  | 'concurrency'
  | 'limiter'
  | 'lockDuration'
  | 'stalledInterval'
  | 'maxStalledCount'
  | 'removeOnComplete'
  | 'removeOnFail'
>;

/**
 * Processes jobs from `queue` while the application runs, unless
 * `bullmq.workers` is false.
 *
 * ```ts
 * provideWorker(EmailQueue, (job) => inject(Mailer).send(job.data), { concurrency: 5 });
 * ```
 */
export function provideWorker<Data, Result>(
  queue: QueueDefinition<Data, Result>,
  process: JobProcessor<Data, Result>,
  options: WorkerOptions = {},
): Provider[] {
  return [
    onStart(() => {
      inject(QueueWorkers).start(queue, process, options);
    }),
    onShutdown(() => inject(QueueWorkers).close()),
  ];
}

interface RunningWorker {
  readonly worker: Pick<Worker, 'close'>;
  readonly connection: Redis;
}

export class QueueWorkers {
  private readonly bullmq = inject(BullMQ);
  private readonly injector = inject(Injector);
  private readonly tracer = inject(Tracer);
  private readonly log = inject(Logger).child('bullmq');
  private readonly durations: Histogram | undefined;
  private readonly workers = new Map<string, RunningWorker>();
  private closing: Promise<void> | undefined;
  private announcedDisabled = false;

  constructor() {
    this.durations = inject(METRICS, { optional: true })?.histogram(
      'queue_job_duration_seconds',
      'Queue job processing duration in seconds, by queue and outcome.',
      {
        labels: ['queue', 'outcome'],
        buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 15, 60, 300, 900],
      },
    );
  }

  start<Data, Result>(
    queue: QueueDefinition<Data, Result>,
    process: JobProcessor<Data, Result>,
    options: WorkerOptions,
  ): void {
    const name = queue.queueName;
    if (!this.bullmq.workersEnabled) {
      if (!this.announcedDisabled) {
        this.announcedDisabled = true;
        this.log.info('Workers are disabled in this instance');
      }
      return;
    }
    if (this.workers.has(name)) {
      throw new Error(`Queue "${name}" already has a worker.`);
    }

    this.injector.get(queue);
    const connection = this.bullmq.workerConnection();
    const worker = new Worker<Data, Result>(
      this.bullmq.keyName(name),
      (job, _token, signal) => this.run(job, { queue: name, process, signal }),
      {
        ...options,
        connection,
        prefix: this.bullmq.prefix,
      },
    );
    worker.on('error', (error) =>
      this.log.warn('Worker error', { queue: name, err: error }),
    );
    this.workers.set(name, { worker, connection });
    this.log.info('Worker started', {
      queue: name,
      concurrency: options.concurrency ?? 1,
    });
  }

  close(): Promise<void> {
    this.closing ??= Promise.allSettled(
      [...this.workers].map(async ([name, { worker, connection }]) => {
        await worker.close();
        connection.disconnect();
        this.log.info('Worker stopped', { queue: name });
      }),
    ).then(() => undefined);
    return this.closing;
  }

  private run<Data, Result>(
    job: Job<Data, Result>,
    processing: Processing<Data, Result>,
  ): Promise<Result> {
    const { queue } = processing;
    const attempt = job.attemptsMade + 1;
    return withLogFields(
      { queue, jobId: job.id, jobName: job.name, attempt },
      () =>
        this.tracer.span(
          `queue process ${queue}`,
          (span) => {
            describeJob(span, job, queue);
            return this.execute(job, processing, span);
          },
          {
            kind: 'consumer',
            parent: parseTraceparent(job.opts.telemetry?.metadata),
          },
        ),
    );
  }

  private async execute<Data, Result>(
    job: Job<Data, Result>,
    { queue, process, signal }: Processing<Data, Result>,
    span: Span,
  ): Promise<Result> {
    const started = performance.now();
    this.log.debug('Job started');
    let outcome = 'success';
    try {
      const result = await runInInjectionContext(this.injector, () =>
        process(job, { signal: signal ?? new AbortController().signal }),
      );
      this.log.debug('Job finished', {
        durationMs: Math.round(performance.now() - started),
      });
      return result;
    } catch (error) {
      outcome = 'failure';
      span.status = 'error';
      this.logFailure(job, error, started);
      throw error;
    } finally {
      this.durations?.observe((performance.now() - started) / 1000, {
        queue,
        outcome,
      });
    }
  }

  /** Failures that will be retried are warnings; the last one is an error. */
  private logFailure(job: Job, error: unknown, started: number): void {
    const willRetry =
      !(error instanceof UnrecoverableError) &&
      job.attemptsMade + 1 < (job.opts.attempts ?? 1);
    const fields = {
      err: error,
      durationMs: Math.round(performance.now() - started),
      willRetry,
    };
    if (willRetry) {
      this.log.warn('Job failed; it will be retried', fields);
    } else {
      this.log.error('Job failed', fields);
    }
  }
}

/** A job being processed, from one queue's processor. */
interface Processing<Data, Result> {
  readonly queue: string;
  readonly process: JobProcessor<Data, Result>;
  readonly signal: AbortSignal | undefined;
}

function describeJob(span: Span, job: Job, queue: string): void {
  span.setAttribute('messaging.system', 'bullmq');
  span.setAttribute('messaging.operation.type', 'process');
  span.setAttribute('messaging.destination.name', queue);
  span.setAttribute('bullmq.job.name', job.name);
  span.setAttribute('bullmq.job.attempt', job.attemptsMade + 1);
  if (job.id !== undefined) {
    span.setAttribute('messaging.message.id', job.id);
  }
}
