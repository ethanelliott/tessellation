import { onStart } from '../application/hooks.js';
import { uninterruptible } from '../async/interruptible.js';
import { provideConfig } from '../config/config-section.js';
import { dependsOn } from '../di/depends-on.js';
import { inject, runInInjectionContext } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { withLogFields } from '../logging/log-context.js';
import { Logger } from '../logging/logger.js';
import { MetricsRegistry } from '../metrics/registry.js';
import { supervisedProcess } from '../processes/supervised-process.js';
import { tracedOnFailure } from '../tracing/failure-trace.js';
import { randomHex } from '../tracing/ids.js';
import { type Span, Tracer, untraced } from '../tracing/tracing.js';
import {
  abortAfter,
  describeSchedule,
  scheduledJob,
  timeoutFor,
} from './job-timing.js';
import {
  JOB_BACKENDS,
  JOB_LOCK,
  type JobBackend,
  type JobContext,
  type JobDefinition,
  type JobLease,
  JOBS,
  JobsConfig,
  type ScheduledJob,
} from './jobs.js';
import { LocalJobBackend } from './local-job-backend.js';

/**
 * Runs a job on a schedule for the lifetime of the application, through the
 * backend `jobs.backend` names.
 *
 * ```ts
 * provideJob({
 *   name: 'purge-sessions',
 *   schedule: { cron: '0 * * * *' },
 *   run: ({ signal }) => inject(Sessions).purgeExpired({ signal }),
 * })
 * ```
 */
export function provideJob(job: JobDefinition): Provider[] {
  return [
    provide(JOBS, { useValue: job, multi: true }),
    provideConfig(JobsConfig),
    onStart(
      async () => {
        const jobs = inject(Jobs);
        await jobs.start();
        return () => jobs.stop();
      },
      { commands: false },
    ),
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

interface JobState {
  readonly job: JobDefinition;
  readonly scheduled: ScheduledJob;
  readonly timeout: number | undefined;
  running: Promise<void> | undefined;
  controller: AbortController | undefined;
  lastRun: Date | undefined;
  lastOutcome: JobStatus['lastOutcome'];
  lastDurationMs: number | undefined;
}

interface JobRun {
  readonly state: JobState;
  readonly context: JobContext;
  readonly started: number;
  lockedElsewhere: boolean;
}

/** Runs the jobs registered with `provideJob()` through the configured backend. */
export class Jobs {
  private readonly injector = inject(Injector);
  private readonly log = inject(Logger).child('jobs');
  private readonly tracer = inject(Tracer);
  private readonly metrics = inject(MetricsRegistry);
  private readonly definitions = inject(JOBS, { optional: true }) ?? [];
  private readonly backends = inject(JOB_BACKENDS, { optional: true }) ?? [];
  private readonly settings = inject(JobsConfig);
  private readonly lock = inject(JOB_LOCK, { optional: true });
  private readonly states = new Map<string, JobState>();
  private backend: JobBackend | undefined;
  private started = false;
  private stopping = false;

  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    this.started = true;
    if (!this.settings.enabled) {
      this.log.info('Scheduled jobs are disabled in this instance');
      return;
    }

    const backend = this.createBackend();
    this.warnAboutUnknownJobs();
    for (const job of this.definitions) {
      this.add(job, backend);
    }
    this.backend = backend;
    const scheduled = [...this.states.values()].map((state) => state.scheduled);
    await backend.start(scheduled, (name, scheduledAt, signal) =>
      this.runOnce(name, scheduledAt, signal),
    );
    if (this.settings.backend === 'local' && !schedulesHere()) {
      this.log.info('Scheduled jobs run in process 1 of this instance');
      return;
    }
    this.log.info('Jobs started', {
      backend: this.settings.backend,
      jobs: scheduled.map((job) => `${job.name} (${describeSchedule(job)})`),
    });
  }

  /** Runs a job now, outside its schedule. With a shared backend, resolves once it is queued. */
  trigger(name: string): Promise<void> {
    if (this.stopping) {
      return Promise.reject(
        new Error(`Cannot run job "${name}": jobs have stopped.`),
      );
    }
    const { backend } = this;
    if (backend === undefined || !this.states.has(name)) {
      throw new Error(`No job named "${name}" is scheduled.`);
    }
    return uninterruptible(() => backend.trigger(name));
  }

  /** The jobs scheduled in this instance, and their runs here. */
  status(): JobStatus[] {
    return [...this.states.values()].map((state) => ({
      name: state.job.name,
      schedule: describeSchedule(state.scheduled),
      nextRun: this.backend?.nextRun?.(state.job.name),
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
    await Promise.allSettled([this.backend?.stop(), ...running]);
  }

  private createBackend(): JobBackend {
    const name = this.settings.backend;
    if (name === 'local') {
      return new LocalJobBackend(schedulesHere());
    }
    const provider = this.backends.find((backend) => backend.name === name);
    if (provider === undefined) {
      const known = ['local', ...this.backends.map((backend) => backend.name)];
      throw new Error(
        `jobs.backend is "${name}", which is not provided. Provided: ${known.join(', ')}. The bullmq backend comes with provideBullMQ() from @tessellation/bullmq.`,
      );
    }
    return runInInjectionContext(this.injector, provider.create);
  }

  private warnAboutUnknownJobs(): void {
    const names = new Set(this.definitions.map((job) => job.name));
    for (const name of [
      ...this.settings.disabled,
      ...Object.keys(this.settings.schedules),
    ]) {
      if (!names.has(name)) {
        this.log.warn('The jobs config names a job that does not exist', {
          job: name,
        });
      }
    }
  }

  private add(job: JobDefinition, backend: JobBackend): void {
    if (this.states.has(job.name)) {
      throw new Error(`Two jobs are named "${job.name}".`);
    }
    if (
      job.exclusive === true &&
      !backend.exclusive &&
      this.lock === undefined
    ) {
      throw new Error(
        `Job "${job.name}" is exclusive, which needs a backend that runs each occurrence once, such as jobs.backend: bullmq, or a JOB_LOCK shared by every instance, such as provideJobLock() from @tessellation/postgres or @tessellation/oracle.`,
      );
    }
    if (this.settings.disabled.includes(job.name)) {
      this.log.info('Job disabled', { job: job.name });
      return;
    }
    const { schedules } = this.settings;
    const override = Object.hasOwn(schedules, job.name)
      ? schedules[job.name]
      : undefined;
    this.states.set(job.name, {
      job,
      scheduled: scheduledJob(job, override, this.settings.timezone),
      timeout: timeoutFor(job),
      running: undefined,
      controller: undefined,
      lastRun: undefined,
      lastOutcome: undefined,
      lastDurationMs: undefined,
    });
  }

  private runOnce(
    name: string,
    scheduledAt: Date,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const state = this.states.get(name);
    if (state === undefined) {
      this.log.warn('Skipped a run of a job that is not scheduled here', {
        job: name,
      });
      return Promise.resolve();
    }
    if (state.running !== undefined) {
      return this.skipOverlapping(state, state.running);
    }

    const { job } = state;
    const controller = new AbortController();
    signal?.addEventListener('abort', () => controller.abort(signal.reason), {
      once: true,
    });
    const timer = abortAfter(controller, state.timeout);
    const run: JobRun = {
      state,
      context: {
        name: job.name,
        runId: randomHex(8),
        scheduledAt,
        signal: controller.signal,
      },
      started: performance.now(),
      lockedElsewhere: false,
    };
    state.controller = controller;
    state.lastRun = new Date();

    const traced = withLogFields(
      { job: job.name, runId: run.context.runId },
      () => this.inSpan(job, (span) => this.runTraced(run, span)),
    );
    state.running = traced.finally(() => {
      clearTimeout(timer);
      this.finishRun(run);
    });
    return state.running;
  }

  private inSpan(
    { name, trace }: JobDefinition,
    run: (span: Span) => Promise<void>,
  ): Promise<void> {
    return tracedAs(trace, () =>
      this.tracer.span(`job ${name}`, run, { kind: 'consumer' }),
    );
  }

  private skipOverlapping(
    state: JobState,
    running: Promise<void>,
  ): Promise<void> {
    this.log.warn('Skipped a run: the previous one is still running', {
      job: state.job.name,
    });
    state.lastOutcome = 'skipped';
    this.metrics
      .counter(
        'job_runs_skipped_total',
        'Job runs skipped because the previous run was still going.',
        { labels: ['job'] },
      )
      .inc({ job: state.job.name });
    return running;
  }

  private async runTraced(run: JobRun, span: Span): Promise<void> {
    const { state, context } = run;
    const { job } = state;
    span.setAttribute('job.name', job.name);
    let lease: JobLease | undefined;
    try {
      if (this.needsLock(job)) {
        lease = await this.lock?.acquire(job.name, context.scheduledAt);
        if (lease === undefined) {
          run.lockedElsewhere = true;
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
        durationMs: Math.round(performance.now() - run.started),
      });
    } catch (error) {
      state.lastOutcome = 'failure';
      span.status = 'error';
      this.log.error('Job failed', {
        err: error,
        durationMs: Math.round(performance.now() - run.started),
      });
    } finally {
      if (lease !== undefined) {
        await lease.release().catch((error: unknown) => {
          this.log.warn('Could not release the job lock', { err: error });
        });
      }
    }
  }

  private needsLock(job: JobDefinition): boolean {
    return job.exclusive === true && this.backend?.exclusive !== true;
  }

  private finishRun(run: JobRun): void {
    const { state } = run;
    const { job } = state;
    state.running = undefined;
    state.controller = undefined;
    state.lastDurationMs = performance.now() - run.started;
    if (run.lockedElsewhere) {
      this.metrics
        .counter(
          'job_runs_locked_total',
          'Exclusive job runs skipped because another instance held the lock.',
          { labels: ['job'] },
        )
        .inc({ job: job.name });
      return;
    }
    this.metrics
      .histogram('job_duration_seconds', 'Job run duration in seconds.', {
        labels: ['job', 'outcome'],
        unit: 's',
        buckets: [0.01, 0.1, 0.5, 1, 5, 15, 60, 300, 900, 3600],
      })
      .observe(state.lastDurationMs / 1000, {
        job: job.name,
        outcome: state.lastOutcome ?? 'success',
      });
  }
}

dependsOn(Jobs, JobsConfig);

function tracedAs<R>(trace: JobDefinition['trace'], run: () => R): R {
  if (trace === 'failures') {
    return tracedOnFailure(run);
  }
  return trace === false ? untraced(run) : run();
}

function schedulesHere(): boolean {
  return (supervisedProcess()?.number ?? 1) === 1;
}
