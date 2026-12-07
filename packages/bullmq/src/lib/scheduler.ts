import {
  inject,
  Logger,
  onStart,
  type Provider,
  settings,
} from '@tessellation/core';
import type { JobSchedulerTemplateOptions } from 'bullmq';

import type { QueueDefinition } from './queue.js';

/** When a scheduler adds jobs: a cron pattern or a fixed interval. */
export type JobSchedule =
  | {
      /** A cron pattern, such as `0 3 * * *`. */
      pattern: string;
      /** Time zone for the pattern, such as `Europe/Paris`. Defaults to UTC. */
      tz?: string;
    }
  | {
      /** An interval in milliseconds or a duration such as `5m`. */
      every: settings.Duration;
    };

/** A schedule, and the job it adds. */
export type JobSchedulerOptions<Data> = JobSchedule & {
  /** The job to add. Defaults to one named after the scheduler, with no data. */
  job?: JobTemplate<Data>;
};

export interface JobTemplate<Data> {
  /** Job name. Defaults to the scheduler id. */
  name?: string;
  data?: Data;
  opts?: JobSchedulerTemplateOptions;
}

/**
 * Adds a job to `queue` on a schedule, once per occurrence across instances.
 * Removing it from the code does not remove it from Redis.
 *
 * ```ts
 * provideJobScheduler(ReportQueue, 'nightly-report', { pattern: '0 3 * * *' })
 * ```
 */
export function provideJobScheduler<Data>(
  queue: QueueDefinition<Data>,
  id: string,
  options: JobSchedulerOptions<Data>,
): Provider {
  const template = options.job ?? {};
  const repeat =
    'pattern' in options
      ? { pattern: options.pattern, tz: options.tz ?? 'UTC' }
      : { every: toMilliseconds(options.every, id) };
  return onStart(async () => {
    const log = inject(Logger).child('bullmq');
    await inject(queue).upsertJobScheduler(id, repeat, {
      name: template.name ?? id,
      ...(template.data === undefined ? {} : { data: template.data }),
      ...(template.opts === undefined ? {} : { opts: template.opts }),
    });
    log.info('Job scheduler registered', {
      queue: queue.queueName,
      scheduler: id,
      schedule:
        'pattern' in repeat ? repeat.pattern : `every ${repeat.every}ms`,
    });
  });
}

function toMilliseconds(value: settings.Duration, id: string): number {
  const ms = settings.toMilliseconds(value, `job scheduler "${id}" interval`);
  if (ms <= 0 || ms === Number.POSITIVE_INFINITY) {
    throw new Error(`Job scheduler "${id}" has an invalid interval.`);
  }
  return ms;
}
