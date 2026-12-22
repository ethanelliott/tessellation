import { ApplicationConfig, inject, Logger } from '@tessellation/core';
import type {
  JobBackend,
  JobRunner,
  ScheduledJob,
} from '@tessellation/core/integration';
import { type Job, type JobSchedulerJson, Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';

import { BullMQ } from './bullmq.js';

const SHARED_QUEUE = 'scheduled-jobs';
const OWNER = 'application';
const KEEP = { removeOnComplete: 100, removeOnFail: 100 };

export class BullMQJobBackend implements JobBackend {
  readonly exclusive = true;
  private readonly bullmq = inject(BullMQ);
  private readonly log = inject(Logger).child('jobs');
  private readonly application =
    inject(ApplicationConfig, { optional: true })?.name ?? 'app';
  private readonly queueName: string;
  private readonly queue: Queue<unknown>;
  private worker: Worker | undefined;
  private connection: Redis | undefined;

  constructor() {
    const { bullmq } = this;
    this.queueName =
      bullmq.settings.jobsQueue ??
      `${SHARED_QUEUE}-${this.application.replaceAll(':', '-')}`;
    this.queue = bullmq.queue(
      this.queueName,
      () =>
        new Queue(bullmq.keyName(this.queueName), {
          connection: bullmq.redis,
          prefix: bullmq.prefix,
        }),
    );
  }

  async start(jobs: readonly ScheduledJob[], run: JobRunner): Promise<void> {
    await this.register(jobs);
    await this.leaveSharedQueue(jobs);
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
        data: { [OWNER]: this.application },
        opts: KEEP,
      });
    }
    const names = new Set(jobs.map((job) => job.name));
    for (const scheduler of await this.queue.getJobSchedulers()) {
      if (!names.has(scheduler.key)) {
        await this.unregister(scheduler);
      }
    }
  }

  private async leaveSharedQueue(jobs: readonly ScheduledJob[]): Promise<void> {
    if (this.queueName === SHARED_QUEUE) {
      return;
    }
    const shared = new Queue(this.bullmq.keyName(SHARED_QUEUE), {
      connection: this.bullmq.redis,
      prefix: this.bullmq.prefix,
      skipMetasUpdate: true,
    });
    shared.on('error', (error) =>
      this.log.warn('Queue error', { queue: SHARED_QUEUE, err: error }),
    );
    try {
      const names = new Set(jobs.map((job) => job.name));
      for (const scheduler of await shared.getJobSchedulers()) {
        const owner = ownerOf(scheduler);
        const ours =
          owner === undefined
            ? names.has(scheduler.key)
            : owner === this.application;
        if (ours) {
          await shared.removeJobScheduler(scheduler.key);
          this.log.info('Moved a job schedule out of the shared queue', {
            job: scheduler.key,
            queue: this.queueName,
          });
        }
      }
    } finally {
      await shared.close();
    }
  }

  private async unregister(scheduler: JobSchedulerJson): Promise<void> {
    const job = scheduler.key;
    const owner = ownerOf(scheduler);
    if (owner !== undefined && owner !== this.application) {
      this.log.warn(
        "Another application schedules jobs in the same bullmq.jobsQueue, so each may take the other's runs. Give each its own queue",
        { job, owner, queue: this.queueName },
      );
      return;
    }
    await this.queue.removeJobScheduler(job);
    this.log.info('Removed the schedule of a job that is not scheduled', {
      job,
    });
  }

  private process(concurrency: number, run: JobRunner): void {
    this.connection = this.bullmq.workerConnection();
    this.worker = new Worker(
      this.bullmq.keyName(this.queueName),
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

function ownerOf({ template }: JobSchedulerJson<unknown>): string | undefined {
  const data = template?.data;
  return typeof data === 'object' &&
    data !== null &&
    OWNER in data &&
    typeof data[OWNER] === 'string'
    ? data[OWNER]
    : undefined;
}

function scheduledAt(job: Job): Date {
  return new Date(job.timestamp + (job.opts.delay ?? 0));
}
