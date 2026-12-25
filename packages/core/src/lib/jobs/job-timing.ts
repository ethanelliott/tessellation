import {
  type Duration,
  parseDuration,
  toMilliseconds,
} from '../config/settings-schema.js';
import { timerDelay } from '../util/timeout.js';
import { CronSchedule } from './cron.js';
import type { JobDefinition, JobSchedule, ScheduledJob } from './jobs.js';

const DURATION_WITH_UNIT = /^\s*\d+(?:\.\d+)?\s*(?:ms|s|m|h|d)\s*$/;

export function timeoutFor(job: JobDefinition): number | undefined {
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

export function abortAfter(
  controller: AbortController,
  timeout: number | undefined,
): NodeJS.Timeout | undefined {
  if (timeout === undefined) {
    return undefined;
  }
  return setTimeout(() => {
    controller.abort(new DOMException('The job timed out.', 'TimeoutError'));
  }, timerDelay(timeout));
}

export function scheduledJob(
  job: JobDefinition,
  override: string | undefined,
  timezone: string,
): ScheduledJob {
  assertSchedule(job.name, job.schedule);
  const source = override === undefined ? job.schedule : fromText(override);
  if ('every' in source) {
    const every = intervalOf(job.name, source.every);
    return {
      name: job.name,
      schedule: { every },
      runOnStart: job.runOnStart ?? false,
      next: (after) => new Date(after.getTime() + every),
    };
  }
  const zone = source.timezone ?? timezone;
  const cron = new CronSchedule(source.cron, zone);
  return {
    name: job.name,
    schedule: { cron: source.cron, timezone: zone },
    runOnStart: job.runOnStart ?? false,
    next: (after) => cron.next(after),
  };
}

export function describeSchedule(job: ScheduledJob): string {
  const { schedule } = job;
  if ('every' in schedule) {
    return `every ${schedule.every}ms`;
  }
  return schedule.timezone === 'UTC'
    ? schedule.cron
    : `${schedule.cron} (${schedule.timezone})`;
}

function assertSchedule(name: string, schedule: unknown): void {
  if (typeof schedule !== 'object' || schedule === null) {
    throw new TypeError(
      `Job "${name}" needs a schedule such as { cron: '0 3 * * *' } or { every: '30s' }, not ${JSON.stringify(schedule)}.`,
    );
  }
}

function fromText(text: string): JobSchedule {
  return isDuration(text) ? { every: text } : { cron: text };
}

function isDuration(text: string): text is Extract<Duration, string> {
  return DURATION_WITH_UNIT.test(text);
}

function intervalOf(name: string, every: Duration): number {
  const ms = toMilliseconds(every, `job "${name}" interval`);
  if (ms <= 0 || !Number.isFinite(ms)) {
    throw new TypeError(`Job "${name}" needs a finite interval above 0.`);
  }
  return ms;
}
