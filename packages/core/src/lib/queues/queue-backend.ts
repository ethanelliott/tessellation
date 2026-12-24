import type { JobState, NewJob, StoredJob } from './job.js';

/** A job that a worker took. */
export interface ClaimedJob {
  readonly id: string;
  readonly data: unknown;
  /** Times it has been started, this one included. */
  readonly attempt: number;
  readonly attempts: number;
  /** Milliseconds before the second attempt. */
  readonly backoff: number;
  readonly trace: string | null;
}

/** A job that succeeded, with its result as JSON. */
export interface FinishedJob {
  readonly id: string;
  readonly attempt: number;
  readonly result: string | undefined;
}

/** Why a job failed, and in how many milliseconds to retry it, if at all. */
export interface FailedAttempt {
  readonly error: string;
  readonly retryIn: number | undefined;
}

/** How many jobs a queue has in a state. */
export interface JobCount {
  readonly queue: string;
  readonly state: JobState;
  readonly count: number;
}

/** Which jobs were marked done, and those of them that others wait for. */
export interface Finished {
  readonly done: ReadonlySet<string>;
  readonly awaited: readonly string[];
}

/** A job that a worker lost, and what became of it. */
export interface RescuedJob {
  readonly id: string;
  readonly queue: string;
  readonly state: JobState;
}

/**
 * Keeps the jobs of `defineQueue()`. Queries of `add()` and the like join the
 * caller's transaction, and those of workers do not.
 */
export interface QueueBackend {
  /** Names the database in traces, such as `postgresql`. */
  readonly system: string;
  /** Makes the tables, unless they exist. */
  start: () => Promise<void>;
  /** Calls `wake` when `queue` has a job to run. Returns a function that stops it. */
  onAdded: (queue: string, wake: () => void) => () => void;
  transaction: <R>(fn: () => Promise<R>) => Promise<R>;
  insert: (queue: string, jobs: readonly NewJob[]) => Promise<string[]>;
  /** Takes up to `limit` jobs that are ready, for `lockDuration`. */
  claim: (queue: string, limit: number) => Promise<ClaimedJob[]>;
  /** Makes delayed jobs ready whose time has come. Returns the milliseconds until the next one. */
  promote: (queue: string) => Promise<number | undefined>;
  finish: (jobs: readonly FinishedJob[]) => Promise<Finished>;
  finishInTransaction: (job: FinishedJob) => Promise<Finished>;
  fail: (job: ClaimedJob, attempt: FailedAttempt) => Promise<void>;
  /** Gives jobs back that did not run to the end, without counting the attempt. */
  release: (queue: string, jobs: readonly ClaimedJob[]) => Promise<void>;
  /** Makes jobs ready that waited for `jobs`, once nothing else holds them. */
  releaseAfter: (jobs: readonly string[]) => Promise<void>;
  /** Makes every waiting job ready that nothing holds any more. */
  releaseEvery: () => Promise<void>;
  /** What the jobs returned that this one waited for. */
  results: (id: string) => Promise<unknown[]>;
  /** Keeps this worker's jobs for another `lockDuration`. Returns those it still has. */
  renew: (jobs: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Takes back the jobs of workers that stopped responding. */
  rescue: () => Promise<readonly RescuedJob[]>;
  /** Removes some finished jobs older than `keep` milliseconds. Returns whether there may be more. */
  clean: (state: 'done' | 'failed', keep: number) => Promise<boolean>;
  /** Runs a failed job again, or every one. Returns how many. */
  retry: (queue: string, id?: string) => Promise<number>;
  remove: (queue: string, id: string) => Promise<boolean>;
  find: (queue: string, id: string) => Promise<StoredJob | undefined>;
  failed: (queue: string, limit: number) => Promise<StoredJob[]>;
  counts: (queue: string) => Promise<JobCount[]>;
  /** Of every queue, without the jobs that are done. */
  unfinished: () => Promise<JobCount[]>;
}
