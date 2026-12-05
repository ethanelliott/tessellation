import { onShutdown, onStart } from '../application/hooks.js';
import { defineConfig, provideConfig } from '../config/config-section.js';
import {
  boolean,
  list,
  oneOf,
  parseDuration,
  record,
  type Settings,
  settingsSchema,
  string,
} from '../config/settings-schema.js';
import { inject, runInInjectionContext } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { withLogFields } from '../logging/log-context.js';
import { Logger } from '../logging/logger.js';
import { METRICS } from '../metrics/provide-metrics.js';
import { randomHex } from '../tracing/ids.js';
import { Tracer } from '../tracing/tracing.js';
import { CronSchedule } from './cron.js';

export interface JobContext {
  readonly name: string;
  /** Unique per run; also on the run's log records as `runId`. */
  readonly runId: string;
  readonly scheduledAt: Date;
  /** Aborted when the run times out or the application shuts down. */
  readonly signal: AbortSignal;
}

export interface JobDefinition {
  /** Unique name, used in logs, metrics and the `jobs` config section. */
  name: string;
  /**
   * A cron expression (`0 3 * * *`, `@hourly`), an interval
   * (`{ every: '30s' }`, `{ every: 30_000 }`), or a duration with a unit
   * (`'30s'`). A bare number in a string is not a schedule: write `'30s'`.
   * If the process is paused past several runs (a long GC pause, a suspended
   * VM), the missed runs are skipped and the job runs once.
   */
  schedule: string | { every: string | number };
  /**
   * The work. Runs in the injection context (call `inject()` before the first
   * `await`), inside a log scope and, with tracing on, a span.
   */
  run: (context: JobContext) => unknown;
  /** Also run once as the application starts. Defaults to false. */
  runOnStart?: boolean;
  /**
   * Abort the run's signal after this long (ms or a duration such as `5m`).
   * An invalid value fails startup.
   */
  timeout?: string | number;
  /**
   * Run on one instance at a time across all replicas, through the
   * `JOB_LOCK` (such as `provideJobLock()` from `@tessellation/postgres`).
   * Instances that find the lock taken skip the run. With a cron schedule,
   * every replica plans the same times, so the job runs once per time.
   * Defaults to false: every instance runs every job (see `jobs.enabled`).
   */
  exclusive?: boolean;
}

/** A held job lock. */
export interface JobLease {
  /** Gives the lock up. Called once, when the run ends. */
  release(): Promise<void>;
}

/**
 * Keeps an exclusive job from running on two instances at once. Shared
 * storage, such as a database, implements it.
 */
export interface JobLock {
  /**
   * Takes the lock for the run of `job` planned for `scheduledAt`. Resolves
   * undefined if another instance holds it, or has already started a run
   * planned for that time or later.
   */
  acquire(job: string, scheduledAt: Date): Promise<JobLease | undefined>;
}

/** The lock for jobs with `exclusive: true`. */
export const JOB_LOCK = new InjectionToken<JobLock>('JOB_LOCK');

const JOBS = new InjectionToken<JobDefinition[]>('JOBS');

const jobsShape = {
  /** Run scheduled jobs in this instance. Defaults to true. */
  enabled: boolean(),
  /** Names of jobs not to run. */
  disabled: list(string()),
  /** Schedule overrides by job name: a cron expression or an interval such as 30s. */
  schedules: record(string(/\S/, 'a cron expression or a duration')),
  /** Time zone for cron expressions. Defaults to utc. */
  timezone: oneOf(['utc', 'local']),
};

/** Settings under the `jobs` config section. */
export type JobsSettings = Settings<typeof jobsShape>;

/** The `jobs` config section, registered by `provideJob()`. */
export const JobsConfig = defineConfig('jobs', settingsSchema(jobsShape));

/**
 * Schedules a job for the lifetime of the application.
 *
 * ```ts
 * provideJob({
 *   name: 'purge-sessions',
 *   schedule: '0 * * * *',
 *   run: async ({ signal }) => {
 *     const sessions = inject(Sessions);
 *     await sessions.purgeExpired({ signal });
 *   },
 * })
 * ```
 */
export function provideJob(job: JobDefinition): Provider[] {
  return [
    provide(JOBS, { useValue: job, multi: true }),
    provideConfig(JobsConfig),
    onStart(() => inject(Scheduler).start()),
    onShutdown(() => inject(Scheduler).stop()),
  ];
}

export interface JobStatus {
  readonly name: string;
  readonly schedule: string;
  readonly nextRun: Date | undefined;
  readonly running: boolean;
  readonly lastRun: Date | undefined;
  readonly lastOutcome: 'success' | 'failure' | 'skipped' | undefined;
  readonly lastDurationMs: number | undefined;
}

type Schedule = { next(after: Date): Date; describe: string };

interface JobState {
  readonly job: JobDefinition;
  readonly schedule: Schedule;
  /** Milliseconds before the run's signal is aborted. */
  readonly timeout: number | undefined;
  timer: NodeJS.Timeout | undefined;
  nextRun: Date | undefined;
  running: Promise<void> | undefined;
  controller: AbortController | undefined;
  lastRun: Date | undefined;
  lastOutcome: JobStatus['lastOutcome'];
  lastDurationMs: number | undefined;
}

const DURATION_WITH_UNIT = /^\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h|d)\s*$/;

function timeoutFor(job: JobDefinition): number | undefined {
  if (job.timeout === undefined) {
    return undefined;
  }
  const timeout = parseDuration(job.timeout);
  if (timeout === undefined || timeout === 0) {
    throw new Error(
      `Job "${job.name}" has an invalid timeout ${JSON.stringify(job.timeout)}: use milliseconds or a duration such as "5m".`,
    );
  }
  return timeout;
}

/** setTimeout cannot wait longer than this. */
const MAX_DELAY = 2 ** 31 - 1;

/**
 * Runs the jobs registered with `provideJob()`. A run is skipped while the
 * previous one of the same job is still going. On shutdown, running jobs are
 * aborted (through their signal) and awaited.
 */
export class Scheduler {
  private readonly injector = inject(Injector);
  private readonly log = inject(Logger).child('jobs');
  private readonly tracer = inject(Tracer);
  private readonly metrics = inject(METRICS, { optional: true });
  private readonly definitions = inject(JOBS, { optional: true }) ?? [];
  private readonly settings = inject(JobsConfig, { optional: true }) ?? {};
  private readonly lock = inject(JOB_LOCK, { optional: true });
  private readonly states = new Map<string, JobState>();
  private started = false;
  private stopping = false;

  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;

    if (this.settings.enabled === false) {
      this.log.info('Scheduled jobs are disabled in this instance');
      return;
    }

    const names = new Set(this.definitions.map((job) => job.name));
    for (const name of [
      ...(this.settings.disabled ?? []),
      ...Object.keys(this.settings.schedules ?? {}),
    ]) {
      if (!names.has(name)) {
        this.log.warn('The jobs config names a job that does not exist', {
          job: name,
        });
      }
    }

    for (const job of this.definitions) {
      if (this.states.has(job.name)) {
        throw new Error(`Two jobs are named "${job.name}".`);
      }
      if (job.exclusive === true && this.lock === null) {
        throw new Error(
          `Job "${job.name}" is exclusive, which needs a JOB_LOCK shared by every instance, such as provideJobLock() from @tessellation/postgres.`,
        );
      }
      if (this.settings.disabled?.includes(job.name)) {
        this.log.info('Job disabled', { job: job.name });
        continue;
      }
      const state: JobState = {
        job,
        schedule: this.scheduleFor(job),
        timeout: timeoutFor(job),
        timer: undefined,
        nextRun: undefined,
        running: undefined,
        controller: undefined,
        lastRun: undefined,
        lastOutcome: undefined,
        lastDurationMs: undefined,
      };
      this.states.set(job.name, state);
      this.plan(state, new Date());
      if (job.runOnStart) {
        void this.execute(state, new Date());
      }
    }

    this.log.info('Scheduler started', {
      jobs: [...this.states.values()].map(
        (state) => `${state.job.name} (${state.schedule.describe})`,
      ),
    });
  }

  /** Runs a job now, outside its schedule (for example from an admin endpoint). */
  trigger(name: string): Promise<void> {
    if (this.stopping) {
      return Promise.reject(
        new Error(`Cannot run job "${name}": the scheduler has stopped.`),
      );
    }
    const state = this.states.get(name);
    if (state === undefined) {
      throw new Error(`No job named "${name}" is scheduled.`);
    }
    return this.execute(state, new Date());
  }

  status(): JobStatus[] {
    return [...this.states.values()].map((state) => ({
      name: state.job.name,
      schedule: state.schedule.describe,
      nextRun: state.nextRun,
      running: state.running !== undefined,
      lastRun: state.lastRun,
      lastOutcome: state.lastOutcome,
      lastDurationMs: state.lastDurationMs,
    }));
  }

  /** Stops scheduling, aborts running jobs and waits for them. */
  async stop(): Promise<void> {
    if (this.stopping) {
      return;
    }
    this.stopping = true;
    const running: Promise<void>[] = [];
    for (const state of this.states.values()) {
      clearTimeout(state.timer);
      state.nextRun = undefined;
      state.controller?.abort(
        new DOMException('The application is shutting down.', 'AbortError'),
      );
      if (state.running !== undefined) {
        running.push(state.running);
      }
    }
    if (running.length > 0) {
      this.log.info('Waiting for running jobs', { running: running.length });
    }
    await Promise.allSettled(running);
  }

  private scheduleFor(job: JobDefinition): Schedule {
    const override = this.settings.schedules?.[job.name];
    const source = override ?? job.schedule;
    // A string is a duration only with a unit, so "30" is not read as 30ms.
    const every =
      typeof source === 'object'
        ? parseDuration(source.every)
        : DURATION_WITH_UNIT.test(source)
          ? parseDuration(source)
          : undefined;
    if (every !== undefined && every > 0) {
      return {
        describe: `every ${every}ms`,
        next: (after) => new Date(after.getTime() + every),
      };
    }
    if (typeof source !== 'string') {
      throw new Error(`Job "${job.name}" has an invalid interval.`);
    }
    const cron = new CronSchedule(source, this.settings.timezone ?? 'utc');
    return { describe: source, next: (after) => cron.next(after) };
  }

  private plan(state: JobState, after: Date): void {
    if (this.stopping) {
      return;
    }
    const next = state.schedule.next(after);
    state.nextRun = next;
    this.arm(state, next);
  }

  private arm(state: JobState, at: Date): void {
    const delay = Math.max(0, at.getTime() - Date.now());
    state.timer = setTimeout(
      () => {
        if (this.stopping) {
          return;
        }
        const now = new Date();
        if (now < at) {
          this.arm(state, at); // waited the maximum; keep waiting
          return;
        }
        // Plan from now, not from `at`: if the timer fired late, the runs
        // missed in between are skipped instead of firing back to back.
        this.plan(state, now);
        void this.execute(state, at);
      },
      Math.min(delay, MAX_DELAY),
    );
  }

  private execute(state: JobState, scheduledAt: Date): Promise<void> {
    const { job } = state;
    if (state.running !== undefined) {
      this.log.warn('Skipped a run: the previous one is still running', {
        job: job.name,
      });
      state.lastOutcome = 'skipped';
      this.metrics
        ?.counter(
          'job_runs_skipped_total',
          'Job runs skipped because the previous run was still going.',
          {
            labels: ['job'],
          },
        )
        .inc({ job: job.name });
      return state.running;
    }

    const controller = new AbortController();
    const runId = randomHex(8);
    const { timeout } = state;
    const timer =
      timeout === undefined
        ? undefined
        : setTimeout(
            () =>
              controller.abort(
                new DOMException('The job timed out.', 'TimeoutError'),
              ),
            timeout,
          );
    const started = performance.now();
    let lockedElsewhere = false;
    state.controller = controller;
    state.lastRun = new Date();

    const run = withLogFields({ job: job.name, runId }, () =>
      this.tracer.span(
        `job ${job.name}`,
        async (span) => {
          span.setAttribute('job.name', job.name);
          const context: JobContext = {
            name: job.name,
            runId,
            scheduledAt,
            signal: controller.signal,
          };
          let lease: JobLease | undefined;
          try {
            if (job.exclusive === true && this.lock !== null) {
              lease = await this.lock.acquire(job.name, scheduledAt);
              if (lease === undefined) {
                lockedElsewhere = true;
                state.lastOutcome = 'skipped';
                span.setAttribute('job.skipped', true);
                this.log.debug('Skipped a run: another instance is running it');
                return;
              }
            }
            this.log.debug('Job started');
            await runInInjectionContext(this.injector, () => job.run(context));
            state.lastOutcome = 'success';
            this.log.debug('Job finished', {
              durationMs: Math.round(performance.now() - started),
            });
          } catch (error) {
            state.lastOutcome = 'failure';
            span.status = 'error';
            this.log.error('Job failed', {
              err: error,
              durationMs: Math.round(performance.now() - started),
            });
          } finally {
            if (lease !== undefined) {
              await lease.release().catch((error: unknown) => {
                this.log.warn('Could not release the job lock', {
                  err: error,
                });
              });
            }
          }
        },
        { kind: 'consumer' },
      ),
    );

    state.running = run.finally(() => {
      clearTimeout(timer);
      state.running = undefined;
      state.controller = undefined;
      state.lastDurationMs = performance.now() - started;
      if (lockedElsewhere) {
        this.metrics
          ?.counter(
            'job_runs_locked_total',
            'Exclusive job runs skipped because another instance held the lock.',
            { labels: ['job'] },
          )
          .inc({ job: job.name });
        return;
      }
      this.metrics
        ?.histogram('job_duration_seconds', 'Job run duration in seconds.', {
          labels: ['job', 'outcome'],
          buckets: [0.01, 0.1, 0.5, 1, 5, 15, 60, 300, 900, 3600],
        })
        .observe(state.lastDurationMs / 1000, {
          job: job.name,
          outcome: state.lastOutcome ?? 'success',
        });
    });
    return state.running;
  }
}
