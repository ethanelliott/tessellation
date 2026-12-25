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
  /** What to count the attempt as: 1 when the job got further than before. */
  readonly attempt: number;
}

/** What a job recorded: a step it took, a sleep or wait it began, or an event sent to it. */
export type StepKind = 'step' | 'sleep' | 'wait' | 'event';

/** Names what a job recorded. `position` counts those with the same kind and name, from 1. */
export interface StepKey {
  readonly kind: StepKind;
  readonly name: string;
  readonly position: number;
}

/** What a job recorded, with its value as JSON. */
export interface SavedStep extends StepKey {
  readonly value: string | null;
  readonly savedAt: Date;
}

/** Names a job by its id, or an unfinished one by its key. */
export type JobReference = { readonly id: string } | { readonly key: string };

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

/** Keeps what jobs record, to go on from there. */
export interface StepBackend {
  /** Continues the job after `wait` milliseconds, or at once when it has more than `eventsSeen` events. Forgets its attempts. */
  suspend: (
    job: ClaimedJob,
    pause: { readonly wait: number; readonly eventsSeen: number },
  ) => Promise<void>;
  /** What the job recorded, in order. */
  list: (id: string) => Promise<SavedStep[]>;
  /** Records a step, in the caller's transaction. Returns false when this worker no longer has the job. */
  save: (
    job: Pick<ClaimedJob, 'id' | 'attempt'>,
    step: StepKey,
    value: string | undefined,
  ) => Promise<boolean>;
  /** Records an event for a job that is not done, and wakes it if it is suspended and waited for one with this name. Returns false without such a job. */
  emit: (
    queue: string,
    job: JobReference,
    event: { readonly name: string; readonly value: string | undefined },
  ) => Promise<boolean>;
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
  readonly steps: StepBackend;
  /** Fails an unfinished job for good. Returns false without such a job. */
  cancel: (queue: string, job: JobReference) => Promise<boolean>;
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
