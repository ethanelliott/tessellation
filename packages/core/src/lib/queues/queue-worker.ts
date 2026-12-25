import { inject } from '../di/inject.js';
import type { Injector } from '../di/injector.js';
import { Logger } from '../logging/logger.js';
import { JobRunner } from './job-runner.js';
import type { ClaimedJob } from './queue-backend.js';
import { Queues } from './queues.js';
import type { WorkerDefinition } from './worker.js';

export class QueueWorker<Data, Result> {
  private readonly queues = inject(Queues);
  private readonly log = inject(Logger).child('queues');
  private readonly name: string;
  private readonly concurrency: number;
  private readonly runner: JobRunner<Data, Result>;
  private readonly active = new Map<string, Promise<void>>();
  private look = true;
  private wake = (): void => undefined;
  private timer: NodeJS.Timeout | undefined;
  private promoteAt = 0;
  private filled = false;
  private closed = false;
  private loop: Promise<void> | undefined;
  private unsubscribe = (): void => undefined;

  constructor(worker: WorkerDefinition<Data, Result>, injector: Injector) {
    this.name = worker.queue.queueName;
    this.concurrency = worker.concurrency ?? 1;
    this.runner = new JobRunner(worker, injector);
  }

  start(): void {
    this.unsubscribe = this.queues.backend.onAdded(this.name, () => {
      this.lookAgain();
    });
    this.loop = this.work();
    this.log.info('Worker started', {
      queue: this.name,
      concurrency: this.concurrency,
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.unsubscribe();
    this.wake();
    this.runner.stop();
    await this.loop;
    clearTimeout(this.timer);
    await Promise.all(this.active.values());
    this.runner.close();
    this.log.info('Worker stopped', { queue: this.name });
  }

  private lookAgain(): void {
    this.look = true;
    this.wake();
  }

  private lookIn(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.lookAgain();
    }, ms);
  }

  private async work(): Promise<void> {
    while (!this.closed) {
      const free = this.concurrency - this.active.size;
      if (this.look && free > 0) {
        this.look = false;
        await this.fill(free);
      } else {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
    }
  }

  private async fill(free: number): Promise<void> {
    try {
      const promote = !this.filled || Date.now() >= this.promoteAt;
      if (promote) {
        await this.promote();
      }
      const jobs = await this.queues.backend.claim(this.name, free);
      this.filled = jobs.length === free;
      await this.take(jobs);
      if (this.filled || !promote) {
        this.look = true;
      } else {
        this.lookIn(Math.max(this.promoteAt - Date.now(), 0));
      }
    } catch (error) {
      this.filled = false;
      this.log.warn('Could not look for jobs; trying again', {
        queue: this.name,
        err: error,
      });
      this.lookIn(this.queues.settings.pollInterval);
    }
  }

  private async promote(): Promise<void> {
    const { pollInterval } = this.queues.settings;
    const wait = await this.queues.backend.promote(this.name);
    this.promoteAt = Date.now() + Math.min(wait ?? pollInterval, pollInterval);
  }

  private async take(jobs: readonly ClaimedJob[]): Promise<void> {
    if (this.closed) {
      if (jobs.length > 0) {
        await this.queues.backend.release(this.name, jobs);
      }
      return;
    }
    for (const job of jobs) {
      const running = this.runner.run(job).finally(() => {
        this.active.delete(job.id);
        this.wake();
      });
      this.active.set(job.id, running);
    }
  }
}
