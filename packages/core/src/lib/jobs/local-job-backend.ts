import { timerDelay } from '../util/timeout.js';
import type { JobBackend, JobRunner, ScheduledJob } from './jobs.js';

interface Planned {
  readonly job: ScheduledJob;
  timer: NodeJS.Timeout | undefined;
  nextRun: Date | undefined;
}

export class LocalJobBackend implements JobBackend {
  readonly exclusive = false;
  private readonly planned = new Map<string, Planned>();
  private run: JobRunner | undefined;
  private stopped = false;

  constructor(private readonly scheduling: boolean) {}

  start(jobs: readonly ScheduledJob[], run: JobRunner): void {
    this.run = run;
    if (!this.scheduling) {
      return;
    }
    const now = new Date();
    for (const job of jobs) {
      const planned: Planned = { job, timer: undefined, nextRun: undefined };
      this.planned.set(job.name, planned);
      this.plan(planned, now);
      if (job.runOnStart) {
        void run(job.name, now);
      }
    }
  }

  trigger(name: string): Promise<void> {
    if (this.run === undefined) {
      return Promise.reject(
        new Error('The local job backend has not started.'),
      );
    }
    return this.run(name, new Date());
  }

  nextRun(name: string): Date | undefined {
    return this.planned.get(name)?.nextRun;
  }

  stop(): Promise<void> {
    this.stopped = true;
    for (const planned of this.planned.values()) {
      clearTimeout(planned.timer);
      planned.nextRun = undefined;
    }
    return Promise.resolve();
  }

  private plan(planned: Planned, after: Date): void {
    if (this.stopped) {
      return;
    }
    const next = planned.job.next(after);
    planned.nextRun = next;
    this.arm(planned, next);
  }

  private arm(planned: Planned, at: Date): void {
    const delay = Math.max(0, at.getTime() - Date.now());
    planned.timer = setTimeout(() => {
      if (this.stopped) {
        return;
      }
      const now = new Date();
      if (now < at) {
        this.arm(planned, at);
        return;
      }
      this.plan(planned, now);
      void this.run?.(planned.job.name, at);
    }, timerDelay(delay));
  }
}
