import { defineConfig } from '../config/config-section.js';
import {
  boolean,
  type Duration,
  list,
  record,
  type Settings,
  string,
} from '../config/settings-schema.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

export interface JobContext {
  readonly name: string;
  /** Unique per run; also on the run's log records as `runId`. */
  readonly runId: string;
  readonly scheduledAt: Date;
  /** Aborted when the run times out or the application shuts down. */
  readonly signal: AbortSignal;
}

/**
 * When a job runs: a cron expression in a time zone (`jobs.timezone`, UTC by
 * default), or a fixed interval.
 */
export type JobSchedule =
  | { readonly cron: string; readonly timezone?: string }
  | { readonly every: Duration };

export interface JobDefinition {
  /** Unique name, used in logs, metrics and the `jobs` config section. */
  name: string;
  /** `{ cron: '0 3 * * *' }`, `{ cron: '0 9 * * 1', timezone: 'Europe/Paris' }` or `{ every: '30s' }`. */
  schedule: JobSchedule;
  /** The work. Runs in the injection context. */
  run: (context: JobContext) => unknown;
  /** Also run once as the application starts. Defaults to false. */
  runOnStart?: boolean;
  /** Abort the run's signal after this long, such as `5m`. */
  timeout?: Duration;
  /**
   * Run each occurrence on one instance only. The `bullmq` backend always
   * does; the `local` backend needs a `JOB_LOCK`. Defaults to false.
   */
  exclusive?: boolean;
  /**
   * Set false to leave the runs, and all that they do, out of traces, or
   * `'failures'` to export only the traces of runs that fail. Services that
   * such a run calls are told not to record the trace. Defaults to true.
   */
  trace?: boolean | 'failures';
}

/** A job as a backend schedules it, with the `jobs` config applied. */
export interface ScheduledJob {
  readonly name: string;
  readonly schedule:
    | { readonly cron: string; readonly timezone: string }
    | { readonly every: number };
  readonly runOnStart: boolean;
  /** The occurrence after `after`. */
  readonly next: (after: Date) => Date;
}

/** Runs one occurrence of a job, resolving when it has finished. */
export type JobRunner = (
  name: string,
  scheduledAt: Date,
  signal?: AbortSignal,
) => Promise<void>;

/** Decides when jobs run, and on which instance. */
export interface JobBackend {
  /** Whether each occurrence runs on one instance only, without a `JOB_LOCK`. */
  readonly exclusive: boolean;
  /** Starts running `jobs` through `run`. */
  start: (
    jobs: readonly ScheduledJob[],
    run: JobRunner,
  ) => void | Promise<void>;
  /** Runs a job now, outside its schedule. */
  trigger: (name: string) => Promise<void>;
  /** When the job next runs here, if this backend knows. */
  nextRun?: (name: string) => Date | undefined;
  /** Stops starting runs. Running ones have already been aborted. */
  stop: () => Promise<void>;
}

/** A job backend that `jobs.backend` can name. */
export interface JobBackendProvider {
  readonly name: string;
  /** Creates the backend, in the injection context. */
  readonly create: () => JobBackend;
}

export const JOB_BACKENDS = new InjectionToken<JobBackendProvider[]>(
  'JOB_BACKENDS',
);

/**
 * Adds a job backend that `jobs.backend` can choose.
 *
 * ```ts
 * provideJobBackend('bullmq', () => new BullMQJobBackend())
 * ```
 */
export function provideJobBackend(
  name: string,
  create: () => JobBackend,
): Provider {
  return provide(JOB_BACKENDS, { useValue: { name, create }, multi: true });
}

/** A held job lock. */
export interface JobLease {
  /** Gives the lock up when the run ends. */
  release: () => Promise<void>;
}

/** Keeps an exclusive job from running on two instances at once. */
export interface JobLock {
  /**
   * Takes the lock for the run planned for `scheduledAt`, or resolves
   * undefined if another instance holds it or already ran it.
   */
  acquire: (job: string, scheduledAt: Date) => Promise<JobLease | undefined>;
}

/** The lock for exclusive jobs on the `local` backend. */
export const JOB_LOCK = new InjectionToken<JobLock>('JOB_LOCK');

export const JOBS = new InjectionToken<JobDefinition[]>('JOBS');

const jobsShape = {
  /** Run scheduled jobs in this instance. */
  enabled: boolean().default(true),
  /** What runs jobs: `local` timers in each instance, or a backend such as `bullmq`. */
  backend: string(/^[\w-]+$/, 'a backend name').default('local'),
  /** Names of jobs not to run. */
  disabled: list(string()).default([]),
  /** Schedule overrides by job name: a cron expression or an interval such as 30s. */
  schedules: record(string(/\S/, 'a cron expression or a duration')).default(
    {},
  ),
  /** IANA time zone for cron expressions that name none. */
  timezone: string(/\S/, 'a time zone').default('UTC'),
};

/** Settings under the `jobs` config section. */
export type JobsSettings = Settings<typeof jobsShape>;

/** The `jobs` config section, registered by `provideJob()`. */
export const JobsConfig = defineConfig('jobs', jobsShape, {
  registeredBy: 'provideJob()',
});
