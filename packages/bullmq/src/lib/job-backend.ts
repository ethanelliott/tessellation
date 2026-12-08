import { inject, Logger } from '@tessellation/core';
import type {
  JobBackend,
  JobRunner,
  ScheduledJob,
} from '@tessellation/core/integration';
import { type Job, Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';

import { BullMQ } from './bullmq.js';

const QUEUE = 'scheduled-jobs';
const KEEP = { removeOnComplete: 100, removeOnFail: 100 };

export class BullMQJobBackend implements JobBackend {
  readonly exclusive = true;
  private readonly bullmq = inject(BullMQ);
  private readonly log = inject(Logger).child('jobs');
  private readonly queue: Queue;
  private worker: Worker | undefined;
  private connection: Redis | undefined;

  constructor() {
    const { bullmq } = this;
    this.queue = bullmq.queue(
      QUEUE,
      () =>
        new Queue(bullmq.keyName(QUEUE), {
          connection: bullmq.redis,
          prefix: bullmq.prefix,
        }),
    );
  }

  async start(jobs: readonly ScheduledJob[], run: JobRunner): Promise<void> {
    await this.register(jobs);
    if (this.bullmq.workersEnabled) {
      this.process(jobs.length, run);
    }
    for (const job of jobs.filter((scheduled) => scheduled.runOnStart)) {
      await this.queue.add(job.name, null, {
        ...KEEP,
        jobId: `${job.name}-on-start`,
        removeOnComplete: true,
        removeOnFail: true,
      });
    }
  }

  async trigger(name: string): Promise<void> {
    await this.queue.add(name, null, KEEP);
  }

  async stop(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }

  private async register(jobs: readonly ScheduledJob[]): Promise<void> {
    for (const job of jobs) {
      await this.queue.upsertJobScheduler(job.name, repeatOf(job), {
        name: job.name,
        opts: KEEP,
      });
    }
    const names = new Set(jobs.map((job) => job.name));
    for (const scheduler of await this.queue.getJobSchedulers()) {
      if (!names.has(scheduler.key)) {
        await this.queue.removeJobScheduler(scheduler.key);
        this.log.info('Removed the schedule of a job that is not scheduled', {
          job: scheduler.key,
        });
      }
    }
  }

  private process(concurrency: number, run: JobRunner): void {
    this.connection = this.bullmq.workerConnection();
    this.worker = new Worker(
      this.bullmq.keyName(QUEUE),
      (job: Job, _token, signal) => run(job.name, scheduledAt(job), signal),
      {
        connection: this.connection,
        prefix: this.bullmq.prefix,
        concurrency: Math.max(1, concurrency),
      },
    );
    this.worker.on('error', (error) =>
      this.log.warn('Worker error', { err: error }),
    );
  }
}

function repeatOf(
  job: ScheduledJob,
): { every: number } | { pattern: string; tz: string } {
  const { schedule } = job;
  return 'every' in schedule
    ? { every: schedule.every }
    : { pattern: schedule.cron, tz: schedule.timezone };
}

function scheduledAt(job: Job): Date {
  return new Date(job.timestamp + (job.opts.delay ?? 0));
}
