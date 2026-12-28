import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { checkJobData } from '../util/not-json.js';

/** Where a job is: waiting for other jobs, ready to run now or later, running, or finished. */
export type JobState =
  'waiting' | 'ready' | 'delayed' | 'active' | 'done' | 'failed';

export interface RetryOptions {
  /** Times to run the job before it fails for good. Defaults to 5. */
  attempts?: number;
  /** Pause before the second attempt, which doubles before each later one, up to an hour. Defaults to 5s. */
  backoff?: Duration;
}

export interface JobOptions extends RetryOptions {
  /** Run it this long from now. */
  delay?: Duration;
  /** Run it at this time. */
  runAt?: Date;
  /** Jobs with a higher priority run first. Defaults to 0. */
  priority?: number;
  /** Run it once these jobs are done, in this queue or others: their ids. While one of them has failed it waits for that job to be retried. */
  after?: string | readonly string[];
  /** Add it only when the queue has no unfinished job with this key. */
  key?: string;
}

/** A job as the queue keeps it. */
export interface StoredJob<Data = unknown, Result = unknown> {
  readonly id: string;
  readonly key: string | null;
  readonly data: Data;
  readonly state: JobState;
  readonly priority: number;
  /** Times it has been started. */
  readonly attempt: number;
  readonly attempts: number;
  /** When it is to run, or was. */
  readonly runAt: Date;
  /** What the worker returned, once done. */
  readonly result: Result | null;
  /** Why its last attempt failed. */
  readonly error: string | null;
  readonly createdAt: Date;
  readonly finishedAt: Date | null;
}

/** Something a job recorded, or an event sent to it. */
export interface JobStep {
  readonly kind: 'step' | 'sleep' | 'wait' | 'event';
  readonly name: string;
  /** What the step returned, or the event's value. */
  readonly value: unknown;
  readonly savedAt: Date;
}

/** Throw it, or a subclass, from a worker to fail a job for good, whatever attempts are left. */
export class UnrecoverableError extends Error {
  override readonly name: string = 'UnrecoverableError';
}

/** A job to add, with every option filled in. */
export interface NewJob {
  readonly data: unknown;
  readonly key: string | undefined;
  readonly priority: number;
  readonly attempts: number;
  readonly backoff: number;
  readonly delay: number;
  readonly runAt: Date | undefined;
  readonly after: readonly string[];
  readonly trace: string | undefined;
}

export const JOB_ID = /^\d{1,18}$/;
const LARGEST = 2_147_483_647;

export function newJob(
  data: unknown,
  options: JobOptions,
  trace: string | undefined,
): NewJob {
  const { key, runAt, priority = 0, attempts = 5 } = options;
  checkJobData(data);
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > LARGEST) {
    throw new TypeError(`A job needs at least 1 attempt, not ${attempts}.`);
  }
  if (!Number.isInteger(priority) || Math.abs(priority) > LARGEST) {
    throw new TypeError(`A job's priority is an integer, not ${priority}.`);
  }
  if (runAt !== undefined && options.delay !== undefined) {
    throw new TypeError('Give a job a delay or a runAt, not both.');
  }
  return {
    data,
    key,
    priority,
    attempts,
    backoff: finite(options.backoff ?? '5s', 'job backoff'),
    delay: finite(options.delay ?? 0, 'job delay'),
    runAt,
    after: ids(options.after ?? []),
    trace,
  };
}

function ids(after: string | readonly string[]): string[] {
  const unique = [...new Set(typeof after === 'string' ? [after] : after)];
  const wrong = unique.find((id) => !JOB_ID.test(id));
  if (wrong !== undefined) {
    throw new TypeError(`"${wrong}" is not the id of a job.`);
  }
  return unique;
}

function finite(value: Duration, name: string): number {
  const ms = toMilliseconds(value, name);
  if (!Number.isFinite(ms)) {
    throw new TypeError(`Invalid ${name}: it has to end.`);
  }
  return ms;
}

const HOUR = 3_600_000;

export function pauseBefore(attempt: number, backoff: number): number {
  const pause = Math.min(backoff * 2 ** (attempt - 1), HOUR);
  return pause * (0.9 + Math.random() * 0.2);
}
