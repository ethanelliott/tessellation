import {
  type Histogram,
  inject,
  Injector,
  type Json,
  Logger,
  MetricsRegistry,
  onStart,
  type Provider,
  runInInjectionContext,
  type Span,
  Tracer,
  withLogFields,
} from '@tessellation/core';
import { parseTraceparent } from '@tessellation/core/integration';
import {
  type WorkerOptions as BullMQWorkerOptions,
  type Job,
  UnrecoverableError,
  WaitingError,
  Worker,
} from 'bullmq';
import type { Redis } from 'ioredis';

import { BullMQ } from './bullmq.js';
import type { QueueDefinition } from './queue.js';

export interface WorkerContext<Data> {
  /** The data the job was added with, as JSON keeps it: a `Date` is a string. */
  readonly data: Json<Data>;
  readonly id: string;
  /** The name the job was added with, such as `welcome`. */
  readonly name: string;
  /** 1 on the first attempt. */
  readonly attempt: number;
  /**
   * Aborted when the job is cancelled or the worker closes. A job that
   * rejects with the abort as the worker closes goes back to the queue, for
   * another worker to run, without using up an attempt.
   */
  readonly signal: AbortSignal;
  /** The BullMQ job, for progress updates and other BullMQ features. */
  readonly job: Job<Data>;
}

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

export interface WorkerDefinition<Data, Result> extends WorkerOptions {
  /** The queue to process. */
  readonly queue: QueueDefinition<Data, Result>;
  /**
   * Processes one job in the injection context. Throw to fail the attempt;
   * throw `UnrecoverableError` to skip retries.
   */
  readonly run: (context: WorkerContext<Data>) => Result | Promise<Result>;
}

/**
 * Processes jobs from a queue while the application runs, unless
 * `bullmq.workers` is false.
 *
 * ```ts
 * provideWorker({
 *   queue: EmailQueue,
 *   run: ({ data }) => inject(Mailer).send(data),
 *   concurrency: 5,
 * });
 * ```
 */
export function provideWorker<Data, Result>(
  worker: WorkerDefinition<Data, Result>,
): Provider[] {
  return [
    onStart(
      () => {
        const workers = inject(QueueWorkers);
        workers.start(worker);
        return () => workers.close();
      },
      { commands: false },
    ),
  ];
}

interface RunningWorker {
  readonly worker: Pick<Worker, 'close'>;
  readonly connection: Redis;
}

class QueueWorkers {
  private readonly bullmq = inject(BullMQ);
  private readonly injector = inject(Injector);
  private readonly tracer = inject(Tracer);
  private readonly log = inject(Logger).child('bullmq');
  private readonly durations: Histogram;
  private readonly workers = new Map<string, RunningWorker>();
  private readonly stopping = new AbortController();
  private closing: Promise<void> | undefined;
  private announcedDisabled = false;

  constructor() {
    this.durations = inject(MetricsRegistry).histogram(
      'queue_job_duration_seconds',
      'Queue job processing duration in seconds, by queue and outcome.',
      {
        labels: ['queue', 'outcome'],
        unit: 's',
        buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 15, 60, 300, 900],
      },
    );
  }

  start<Data, Result>({
    queue,
    run: process,
    ...options
  }: WorkerDefinition<Data, Result>): void {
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
      (job, token, signal) =>
        this.run(job, { queue: name, process, token, signal }),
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
    this.stopping.abort(
      new DOMException('The worker is closing.', 'AbortError'),
    );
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
    { queue, process, token, signal }: Processing<Data, Result>,
    span: Span,
  ): Promise<Result> {
    const started = performance.now();
    this.log.debug('Job started');
    let outcome = 'success';
    try {
      const result = await runInInjectionContext(this.injector, () =>
        process({
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Redis kept the data as JSON.
          data: job.data as Json<Data>,
          id: job.id ?? '',
          name: job.name,
          attempt: job.attemptsMade + 1,
          signal: AbortSignal.any([
            this.stopping.signal,
            ...(signal === undefined ? [] : [signal]),
          ]),
          job,
        }),
      );
      this.log.debug('Job finished', {
        durationMs: Math.round(performance.now() - started),
      });
      return result;
    } catch (error) {
      if (this.wasInterrupted(error)) {
        outcome = 'interrupted';
        return await this.returnToQueue(job, token);
      }
      outcome = 'failure';
      span.status = 'error';
      this.logFailure(job, error, started);
      throw error;
    } finally {
      this.durations.observe((performance.now() - started) / 1000, {
        queue,
        outcome,
      });
    }
  }

  private async returnToQueue(
    job: Job,
    token: string | undefined,
  ): Promise<never> {
    await job.moveToWait(token);
    this.log.info('Job interrupted by shutdown; returned to the queue');
    throw new WaitingError();
  }

  private wasInterrupted(error: unknown): boolean {
    const { signal } = this.stopping;
    return (
      signal.aborted &&
      (error === signal.reason ||
        (error instanceof Error &&
          (error.name === 'AbortError' || error.cause === signal.reason)))
    );
  }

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

interface Processing<Data, Result> {
  readonly queue: string;
  readonly process: WorkerDefinition<Data, Result>['run'];
  readonly token: string | undefined;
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
