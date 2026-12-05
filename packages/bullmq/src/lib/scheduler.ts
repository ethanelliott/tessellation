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
      every: string | number;
    };

export interface JobTemplate<Data> {
  /** Job name. Defaults to the scheduler id. */
  name?: string;
  data?: Data;
  opts?: JobSchedulerTemplateOptions;
}

/**
 * Adds a job to `queue` on a schedule, once per occurrence however many
 * instances run: every instance registers the same scheduler (by `id`) on
 * start, and BullMQ keeps one. Process the jobs with `provideWorker()`.
 *
 * ```ts
 * provideJobScheduler(ReportQueue, 'nightly-report', { pattern: '0 3 * * *' }),
 * provideWorker(ReportQueue, () => inject(Reports).sendNightly()),
 * ```
 *
 * Removing a scheduler from the code does not remove it from Redis; call
 * `inject(ReportQueue).removeJobScheduler(id)` once to stop it.
 */
export function provideJobScheduler<Data>(
  queue: QueueDefinition<Data, unknown>,
  id: string,
  schedule: JobSchedule,
  template: JobTemplate<Data> = {},
): Provider {
  const repeat =
    'pattern' in schedule
      ? { pattern: schedule.pattern, tz: schedule.tz ?? 'UTC' }
      : { every: toMilliseconds(schedule.every, id) };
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

function toMilliseconds(value: string | number, id: string): number {
  const ms = settings.parseDuration(value);
  if (ms === undefined || ms <= 0) {
    throw new Error(`Job scheduler "${id}" has an invalid interval.`);
  }
  return ms;
}
