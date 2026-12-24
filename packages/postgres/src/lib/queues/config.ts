import { defineConfig, settings } from '@tessellation/core';

const shape = {
  /** Run workers in this instance. */
  workers: settings.boolean().default(true),
  /** Learn of new jobs at once, through `LISTEN` and `NOTIFY`, instead of at the next poll. Takes a connection besides the pool's. */
  notify: settings.boolean().default(true),
  /** How often an idle worker looks for jobs that no notification announced. */
  pollInterval: settings.duration().default('5s'),
  /** How long a job stays with a worker that no longer responds, before another runs it. */
  lockDuration: settings.duration().default('30s'),
  /** How long to keep jobs that succeeded. */
  keepDone: settings.duration().default('1d'),
  /** How long to keep jobs that failed for good. */
  keepFailed: settings.duration().default('30d'),
};

/** Settings under the `queues` config section. */
export type QueuesSettings = settings.Settings<typeof shape>;

/** The `queues` config section. Overrides the settings passed to `provideQueues()`. */
export const QueuesConfig = defineConfig('queues', shape, {
  registeredBy: 'provideQueues()',
});
