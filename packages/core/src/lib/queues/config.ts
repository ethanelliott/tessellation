import { defineConfig } from '../config/config-section.js';
import { boolean, duration, type Settings } from '../config/settings-schema.js';

const shape = {
  /** Run workers in this instance. */
  workers: boolean().default(true),
  /** With PostgreSQL, learn of new jobs at once, through `LISTEN` and `NOTIFY`, instead of at the next poll. Takes a connection besides the pool's. */
  notify: boolean().default(true),
  /** How often an idle worker looks for jobs that no notification announced. */
  pollInterval: duration().default('5s'),
  /** How long a job stays with a worker that no longer responds, before another runs it. */
  lockDuration: duration().default('30s'),
  /** How long to keep jobs that succeeded. */
  keepDone: duration().default('1d'),
  /** How long to keep jobs that failed for good. */
  keepFailed: duration().default('30d'),
};

/** Settings under the `queues` config section. */
export type QueuesSettings = Settings<typeof shape>;

/** The `queues` config section. Overrides the settings passed to `provideQueues()`. */
export const QueuesConfig = defineConfig('queues', shape, {
  registeredBy: 'provideQueues()',
});
