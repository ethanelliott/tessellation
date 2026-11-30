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
  Tracer,
  withLogFields,
} from '@tessellation/core';
import {
  type Job,
  UnrecoverableError,
  Worker,
  type WorkerOptions as BullMQWorkerOptions,
} from 'bullmq';
import type { Redis } from 'ioredis';

import { BullMQ } from './bullmq.js';
import type { QueueDefinition } from './queue.js';

export interface WorkerContext {
  /**
   * Aborted when the job is cancelled (`worker.cancelJob()`). Pass it to
   * fetch() and other cancellable work.
   */
  readonly signal: AbortSignal;
}

/**
 * Processes one job. Runs in the injection context (call `inject()` before
 * the first `await`), in a log scope with the queue, job id and attempt, and,
 * with tracing on, in a span continuing the trace that added the job. Throw
 * to fail the attempt; BullMQ retries it if `attempts` allows, unless the
 * error is an `UnrecoverableError`.
 */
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
 * Processes jobs from `queue` while the application runs, in every instance
 * where the `bullmq.workers` setting is not false. On shutdown the worker
 * stops taking jobs and waits for active ones; a job still running when the
 * process exits is retried by another worker once BullMQ notices it stalled.
 *
 * ```ts
 * provideWorker(EmailQueue, async (job) => {
 *   await inject(Mailer).send(job.data);
 * }, { concurrency: 5 });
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
  readonly worker: Worker;
  readonly connection: Redis;
}

/** @internal Starts and stops the application's workers. */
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

    // Creates the queue too, so queue_jobs reports it.
    this.injector.get(queue);
    const connection = this.bullmq.workerConnection();
    const worker = new Worker<Data, Result>(
      this.bullmq.keyName(name),
      (job, _token, signal) => this.run(name, process, job, signal),
      {
        ...options,
        connection,
        prefix: this.bullmq.prefix,
      },
    );
    worker.on('error', (error) =>
      this.log.warn('Worker error', { queue: name, err: error }),
    );
    this.workers.set(name, { worker: worker as Worker, connection });
    this.log.info('Worker started', {
      queue: name,
      concurrency: options.concurrency ?? 1,
    });
  }

  /** Stops every worker, waiting for active jobs. Safe to call repeatedly. */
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
    queue: string,
    process: JobProcessor<Data, Result>,
    job: Job<Data, Result>,
    signal: AbortSignal | undefined,
  ): Promise<Result> {
    const attempt = job.attemptsMade + 1;
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);

    return withLogFields(
      { queue, jobId: job.id, jobName: job.name, attempt },
      () =>
        this.tracer.span(
          `queue process ${queue}`,
          async (span) => {
            span.setAttribute('messaging.system', 'bullmq');
            span.setAttribute('messaging.operation.type', 'process');
            span.setAttribute('messaging.destination.name', queue);
            span.setAttribute('bullmq.job.name', job.name);
            span.setAttribute('bullmq.job.attempt', attempt);
            if (job.id !== undefined) {
              span.setAttribute('messaging.message.id', job.id);
            }
            this.log.debug('Job started');

            let outcome = 'success';
            try {
              const result = await runInInjectionContext(this.injector, () =>
                process(job, {
                  signal: signal ?? new AbortController().signal,
                }),
              );
              this.log.debug('Job finished', { durationMs: elapsed() });
              return result;
            } catch (error) {
              outcome = 'failure';
              span.status = 'error';
              const willRetry =
                !(error instanceof UnrecoverableError) &&
                attempt < (job.opts.attempts ?? 1);
              const fields = { err: error, durationMs: elapsed(), willRetry };
              if (willRetry) {
                this.log.warn('Job failed; it will be retried', fields);
              } else {
                this.log.error('Job failed', fields);
              }
              throw error;
            } finally {
              this.durations?.observe((performance.now() - started) / 1000, {
                queue,
                outcome,
              });
            }
          },
          {
            kind: 'consumer',
            parent: parseTraceparent(job.opts.telemetry?.metadata),
          },
        ),
    );
  }
}
