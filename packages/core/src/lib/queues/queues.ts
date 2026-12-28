import { onStart } from '../application/hooks.js';
import { type ConfigValues, provideConfig } from '../config/config-section.js';
import { dependsOn } from '../di/depends-on.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { Logger } from '../logging/logger.js';
import type { Gauge } from '../metrics/metrics.js';
import { MetricsRegistry } from '../metrics/registry.js';
import { QueuesConfig } from './config.js';
import type { QueueBackend } from './queue-backend.js';

const QUEUE_BACKEND = new InjectionToken<QueueBackend>('QUEUE_BACKEND', {
  hint: 'List provideQueues() from @tessellation/postgres, @tessellation/sqlite or @tessellation/oracle in providers.',
});

export class Queues implements AsyncDisposable {
  readonly settings = inject(QueuesConfig);
  readonly backend = inject(QUEUE_BACKEND);
  private readonly log = inject(Logger).child('queues');
  private tending: NodeJS.Timeout | undefined;
  private tended: Promise<void> = Promise.resolve();

  constructor() {
    if (this.settings.lockDuration < 1000) {
      throw new Error('queues.lockDuration has to be at least 1s.');
    }
    inject(MetricsRegistry).gauge(
      'queue_jobs',
      'Unfinished and failed jobs in each queue by state. The same on every instance: aggregate with max, not sum.',
      { labels: ['queue', 'state'], collect: (gauge) => this.count(gauge) },
    );
  }

  async start(): Promise<void> {
    await this.backend.start();
    if (this.settings.workers) {
      this.tending = setInterval(() => {
        this.tended = this.tended.then(() => this.tend());
      }, this.settings.lockDuration / 2);
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    clearInterval(this.tending);
    await this.tended;
  }

  private async tend(): Promise<void> {
    try {
      for (const { id, queue, state } of await this.backend.rescue()) {
        this.log.warn('A worker stopped responding; took its job back', {
          queue,
          jobId: id,
          willRetry: state === 'ready',
        });
      }
      await this.backend.releaseEvery();
      await this.clean('done', this.settings.keepDone);
      await this.clean('failed', this.settings.keepFailed);
    } catch (error) {
      this.log.warn('Could not look after the queues', { err: error });
    }
  }

  private async clean(state: 'done' | 'failed', keep: number): Promise<void> {
    let more = true;
    while (more) {
      more = await this.backend.clean(state, keep);
    }
  }

  private async count(gauge: Gauge): Promise<void> {
    const counts = await this.backend.unfinished();
    gauge.reset();
    for (const { queue, state, count } of counts) {
      gauge.set(count, { queue, state });
    }
  }
}

dependsOn(Queues, QUEUE_BACKEND, QueuesConfig);

/**
 * Keeps the jobs of `defineQueue()` in the backend that `create` makes, in
 * the injection context. `values` are defaults for the `queues` config
 * section.
 *
 * ```ts
 * provideQueueBackend(() => new MysqlQueueBackend(inject(Database)), values);
 * ```
 */
export function provideQueueBackend(
  create: () => QueueBackend,
  values: ConfigValues<typeof QueuesConfig> = {},
): Provider[] {
  return [
    provideConfig(QueuesConfig, values),
    provide(QUEUE_BACKEND, { useFactory: create }),
    onStart(async () => {
      await inject(Queues).start();
      return undefined;
    }),
  ];
}
