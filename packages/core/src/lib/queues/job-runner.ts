import { toMilliseconds } from '../config/settings-schema.js';
import { inject, runInInjectionContext } from '../di/inject.js';
import type { Injector } from '../di/injector.js';
import { withLogFields } from '../logging/log-context.js';
import { Logger } from '../logging/logger.js';
import type { Histogram } from '../metrics/metrics.js';
import { MetricsRegistry } from '../metrics/registry.js';
import { parseTraceparent, type Span, Tracer } from '../tracing/tracing.js';
import { Batcher } from '../util/batcher.js';
import type { Json } from '../util/json-type.js';
import {
  JobSteps,
  LOST,
  LostError,
  ProgressError,
  Suspension,
} from './job-steps.js';
import { pauseBefore, UnrecoverableError } from './job.js';
import type { ClaimedJob, FinishedJob } from './queue-backend.js';
import { Queues } from './queues.js';
import type { WorkerDefinition } from './worker.js';

type Outcome = 'success' | 'suspended' | 'failure' | 'interrupted' | 'lost';

export class JobRunner<Data, Result> {
  private readonly queues = inject(Queues);
  private readonly tracer = inject(Tracer);
  private readonly log = inject(Logger).child('queues');
  private readonly durations: Histogram;
  private readonly held = new Map<string, AbortController>();
  private readonly stopping = new AbortController();
  private readonly timeout: number;
  private readonly queue: string;
  private readonly renewals: NodeJS.Timeout;
  private readonly finished = new Batcher<FinishedJob>((jobs) =>
    this.finish(jobs),
  );

  constructor(
    private readonly worker: WorkerDefinition<Data, Result>,
    private readonly injector: Injector,
  ) {
    this.queue = worker.queue.queueName;
    this.timeout = toMilliseconds(
      worker.timeout ?? Number.POSITIVE_INFINITY,
      'provideWorker() timeout',
    );
    this.durations = inject(MetricsRegistry).histogram(
      'queue_job_duration_seconds',
      'Queue job processing duration in seconds, by queue and outcome.',
      {
        labels: ['queue', 'outcome'],
        unit: 's',
        buckets: [0.01, 0.05, 0.1, 0.5, 1, 5, 15, 60, 300, 900],
      },
    );
    this.renewals = setInterval(
      () => void this.renew(),
      this.queues.settings.lockDuration / 3,
    );
  }

  stop(): void {
    this.stopping.abort(
      new DOMException('The worker is closing.', 'AbortError'),
    );
  }

  close(): void {
    clearInterval(this.renewals);
  }

  run(job: ClaimedJob): Promise<void> {
    const { queue } = this;
    const { id, attempt, trace } = job;
    return withLogFields({ queue, jobId: id, attempt }, () =>
      this.tracer.span(
        `queue process ${queue}`,
        async (span) => {
          span.setAttribute('messaging.system', this.queues.backend.system);
          span.setAttribute('messaging.operation.type', 'process');
          span.setAttribute('messaging.destination.name', queue);
          span.setAttribute('messaging.message.id', id);
          await this.timed(job, span);
        },
        { kind: 'consumer', parent: parseTraceparent(trace ?? undefined) },
      ),
    );
  }

  private async timed(job: ClaimedJob, span: Span): Promise<void> {
    const started = performance.now();
    const lost = new AbortController();
    this.log.debug('Job started');
    let outcome: Outcome = 'success';
    try {
      outcome = await this.complete(job, lost);
      this.log.debug(outcome === 'success' ? 'Job finished' : 'Job suspended');
    } catch (error) {
      outcome = await this.failed(job, error, lost.signal);
      span.status = outcome === 'failure' ? 'error' : span.status;
    } finally {
      this.held.delete(job.id);
      const seconds = (performance.now() - started) / 1000;
      this.durations.observe(seconds, { queue: this.queue, outcome });
    }
  }

  private async complete(
    job: ClaimedJob,
    lost: AbortController,
  ): Promise<Outcome> {
    if (this.worker.transaction === true) {
      await this.completeInTransaction(job, lost);
      return 'success';
    }
    const { id, attempt } = job;
    const result = await this.process(job, lost);
    if (result instanceof Suspension) {
      await this.queues.backend.steps.suspend(job, result);
      return 'suspended';
    }
    await this.finished.add({ id, attempt, result: JSON.stringify(result) });
    return 'success';
  }

  private async completeInTransaction(
    job: ClaimedJob,
    lost: AbortController,
  ): Promise<void> {
    const { id, attempt } = job;
    const { backend } = this.queues;
    const { awaited } = await backend.transaction(async () => {
      const result = await this.process(job, lost);
      const finished = await backend.finishInTransaction({
        id,
        attempt,
        result: JSON.stringify(result),
      });
      if (!finished.done.has(id)) {
        throw new LostError(LOST);
      }
      return finished;
    });
    await this.releaseAfter(awaited);
  }

  private async process(
    { id, data, attempt }: ClaimedJob,
    lost: AbortController,
  ): Promise<unknown> {
    this.held.set(id, lost);
    const signals = [this.stopping.signal, lost.signal];
    if (Number.isFinite(this.timeout)) {
      signals.push(AbortSignal.timeout(this.timeout));
    }
    const { backend } = this.queues;
    const signal = AbortSignal.any(signals);
    const result: unknown = await runInInjectionContext(this.injector, () =>
      new JobSteps(
        { id, attempt },
        { backend, signal, inTransaction: this.worker.transaction === true },
      ).run((steps) =>
        this.worker.run({
          // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the queue's add() took a Data, and the backend kept it as JSON.
          data: data as Json<Data>,
          id,
          attempt,
          signal,
          results: () => backend.results(id),
          ...steps,
        }),
      ),
    );
    this.held.delete(id);
    return result;
  }

  private async failed(
    job: ClaimedJob,
    thrown: unknown,
    lost: AbortSignal,
  ): Promise<Outcome> {
    const progressed = thrown instanceof ProgressError;
    const error = progressed ? thrown.cause : thrown;
    const attempt = progressed ? 1 : job.attempt;
    if (lost.aborted || error instanceof LostError) {
      return 'lost';
    }
    try {
      if (this.wasInterrupted(error)) {
        await this.queues.backend.release(this.queue, [job]);
        this.log.info('Job interrupted by shutdown; returned to the queue');
        return 'interrupted';
      }
      const retry =
        !(error instanceof UnrecoverableError) && attempt < job.attempts;
      const retryIn = retry ? pauseBefore(attempt, job.backoff) : undefined;
      this.report(error, retryIn);
      await this.queues.backend.fail(job, {
        error: describe(error),
        retryIn,
        attempt,
      });
    } catch (error_) {
      this.log.error('Could not record how a job ended; it will run again', {
        err: error_,
      });
    }
    return 'failure';
  }

  private report(error: unknown, retryIn: number | undefined): void {
    if (retryIn === undefined) {
      this.log.error('Job failed', { err: error });
    } else {
      this.log.warn('Job failed; it will be retried', {
        err: error,
        retryInMs: Math.round(retryIn),
      });
    }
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

  private async finish(jobs: readonly FinishedJob[]): Promise<void> {
    const { done, awaited } = await this.queues.backend.finish(jobs);
    for (const { id } of jobs) {
      if (!done.has(id)) {
        this.log.warn(LOST, { queue: this.queue, jobId: id });
      }
    }
    await this.releaseAfter(awaited);
  }

  private async releaseAfter(jobs: readonly string[]): Promise<void> {
    if (jobs.length === 0) {
      return;
    }
    try {
      await this.queues.backend.releaseAfter(jobs);
    } catch (error) {
      this.log.warn('Could not start the jobs that waited; they start later', {
        err: error,
      });
    }
  }

  private async renew(): Promise<void> {
    const jobs = [...this.held.keys()];
    if (jobs.length === 0) {
      return;
    }
    try {
      const renewed = await this.queues.backend.renew(jobs);
      for (const id of jobs) {
        const held = renewed.has(id) ? undefined : this.held.get(id);
        if (held !== undefined) {
          this.log.warn(LOST, { queue: this.queue, jobId: id });
          held.abort(new DOMException(LOST, 'AbortError'));
        }
      }
    } catch (error) {
      this.log.warn('Could not keep hold of running jobs', { err: error });
    }
  }
}

function describe(error: unknown): string {
  return error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error);
}
