import { onStart } from '../application/hooks.js';
import type { Duration } from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import type { Provider } from '../di/provider.js';
import { Logger } from '../logging/logger.js';
import type { Json } from '../util/json-type.js';
import type { DurableSteps } from './job-steps.js';
import { QueueWorker } from './queue-worker.js';
import type { QueueDefinition } from './queue.js';
import { Queues } from './queues.js';

export interface WorkerContext<Data> extends DurableSteps {
  /** The data the job was added with, as JSON keeps it: a `Date` is a string. */
  readonly data: Json<Data>;
  readonly id: string;
  /** 1 on the first attempt. */
  readonly attempt: number;
  /**
   * Aborted when the job times out, the worker closes, or another worker took
   * the job over. A job that rejects with the abort as the worker closes goes
   * back to the queue without using up an attempt.
   */
  readonly signal: AbortSignal;
  /** What the jobs in this job's `after` returned, in that order. */
  readonly results: () => Promise<unknown[]>;
}

export interface WorkerDefinition<Data, Result> {
  /** The queue to process. */
  readonly queue: QueueDefinition<Data, Result>;
  /**
   * Processes one job in the injection context. Throw to fail the attempt;
   * throw `UnrecoverableError` to skip retries.
   */
  readonly run: (context: WorkerContext<Data>) => Result | Promise<Result>;
  /** Jobs to run at once in this instance. Defaults to 1. */
  readonly concurrency?: number;
  /** Abort a job's signal after this long, such as `5m`. */
  readonly timeout?: Duration;
  /**
   * Run each job in a transaction that also marks it done, so that what it
   * writes to the queue's database happens exactly once. Defaults to false.
   */
  readonly transaction?: boolean;
}

/**
 * Processes jobs from a queue while the application runs, unless
 * `queues.workers` is false.
 *
 * ```ts
 * provideWorker({
 *   queue: Receipts,
 *   run: ({ data }) => inject(Mailer).sendReceipt(data.orderId),
 *   concurrency: 5,
 * });
 * ```
 */
export function provideWorker<Data, Result>(
  worker: WorkerDefinition<Data, Result>,
): Provider {
  const { concurrency = 1 } = worker;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new TypeError(
      `A worker needs a concurrency of at least 1, not ${concurrency}.`,
    );
  }
  return onStart(
    () => {
      if (!inject(Queues).settings.workers) {
        inject(Logger).child('queues').info('Workers are disabled here', {
          queue: worker.queue.queueName,
        });
        return undefined;
      }
      const running = new QueueWorker(worker, inject(Injector));
      running.start();
      return () => running.close();
    },
    { commands: false },
  );
}
