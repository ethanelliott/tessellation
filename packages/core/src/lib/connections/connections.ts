import { AsyncLocalStorage } from 'node:async_hooks';

import { inject, runInInjectionContext } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import { withLogFields } from '../logging/log-context.js';
import { Logger } from '../logging/logger.js';
import { MetricsRegistry } from '../metrics/registry.js';
import {
  type ConnectionDefinition,
  type ConnectionStatus,
  timingOf,
} from './connection.js';
import { SupervisedConnection } from './supervised-connection.js';

const outsideAnyRequest = AsyncLocalStorage.snapshot();

/** Keeps connections up, and knows how they are. Those from `provideConnection()` are here, too. */
export class Connections implements AsyncDisposable {
  private readonly injector = inject(Injector);
  private readonly log = inject(Logger).child('connections');
  private readonly connections = new Map<string, SupervisedConnection>();
  private readonly drops = inject(MetricsRegistry).counter(
    'connection_drops_total',
    'Times a connection that was up was lost.',
    { labels: ['connection'] },
  );
  private stopped = false;

  constructor() {
    inject(MetricsRegistry).gauge(
      'connection_up',
      'Whether a connection is up (1) or not (0).',
      {
        labels: ['connection'],
        collect: (gauge) => {
          gauge.reset();
          for (const { name, state } of this.status()) {
            if (state !== 'stopped') {
              gauge.set(state === 'up' ? 1 : 0, { connection: name });
            }
          }
        },
      },
    );
  }

  /**
   * Connects, and connects again whenever the connection drops, until the
   * returned function or the application stops it. That function resolves
   * once `run` has ended. For a connection that comes and goes while the
   * application runs; `provideConnection()` is for one that is always there.
   *
   * ```ts
   * const stop = inject(Connections).start({
   *   name: `device-${device.id}`,
   *   run: (connection) => inject(Devices).follow(device, connection),
   * });
   * ```
   */
  start(definition: ConnectionDefinition): () => Promise<void> {
    const { name, run } = definition;
    if (this.stopped) {
      throw new Error(
        `Cannot start the connection "${name}": the application is stopping.`,
      );
    }
    const existing = this.connections.get(name);
    if (existing !== undefined && existing.status.state !== 'stopped') {
      throw new Error(`A connection named "${name}" is already running.`);
    }
    const connection = new SupervisedConnection({
      name,
      run: async (context) =>
        outsideAnyRequest(() =>
          withLogFields({ connection: name }, () =>
            runInInjectionContext(this.injector, () => run(context)),
          ),
        ),
      timing: timingOf(definition),
      log: this.log.child({ connection: name }),
      drops: this.drops,
    });
    this.connections.set(name, connection);
    return () => connection.stop();
  }

  /** How every connection is, including those that were stopped. */
  status(): ConnectionStatus[];
  /** How one connection is. `undefined` if none with this name was started. */
  status(name: string): ConnectionStatus | undefined;
  status(name?: string): ConnectionStatus[] | ConnectionStatus | undefined {
    return name === undefined
      ? [...this.connections.values()].map(({ status }) => status)
      : this.connections.get(name)?.status;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.stopped = true;
    await Promise.all(
      [...this.connections.values()].map((connection) => connection.stop()),
    );
  }
}
