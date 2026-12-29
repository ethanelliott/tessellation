import { AsyncLocalStorage } from 'node:async_hooks';

import { inject, runInInjectionContext } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import { withLogFields } from '../logging/log-context.js';
import { Logger } from '../logging/logger.js';
import { MetricsRegistry } from '../metrics/registry.js';
import { ConnectionMetrics } from './connection-metrics.js';
import {
  type ConnectionDefinition,
  type ConnectionStatus,
  timingOf,
} from './connection.js';
import { SupervisedConnection } from './supervised-connection.js';

const REMEMBERED_FOR = 5 * 60_000;

const outsideAnyRequest = AsyncLocalStorage.snapshot();

/** Keeps connections up, and knows how they are. Those from `provideConnection()` are here, too. */
export class Connections implements AsyncDisposable {
  private readonly injector = inject(Injector);
  private readonly log = inject(Logger).child('connections');
  private readonly connections = new Map<string, SupervisedConnection>();
  private readonly metrics = new ConnectionMetrics(inject(MetricsRegistry), {
    [Symbol.iterator]: () => this.connections.values(),
  });
  private stopped = false;

  /**
   * Connects, and connects again whenever the connection drops, until the
   * returned function or the application stops it. That function resolves
   * once `run` has ended. For a connection that comes and goes while the
   * application runs; `provideConnection()` is for one that is always there.
   *
   * A name can be used again as soon as it was stopped. The new connection
   * waits for the `run` of the old one to end.
   *
   * ```ts
   * const stop = inject(Connections).start({
   *   name: `device-${device.id}`,
   *   run: (connection) => inject(Devices).follow(device, connection),
   * });
   * ```
   */
  start(definition: ConnectionDefinition): () => Promise<void> {
    const { name, run, metricLabel = name } = definition;
    if (this.stopped) {
      throw new Error(
        `Cannot start the connection "${name}": the application is stopping.`,
      );
    }
    const existing = this.connections.get(name);
    if (existing !== undefined && !existing.isLeaving()) {
      throw new Error(`A connection named "${name}" is already running.`);
    }
    const timing = timingOf(definition);
    this.metrics.started(metricLabel);
    const connection = new SupervisedConnection({
      name,
      run: async (context) =>
        outsideAnyRequest(() =>
          withLogFields({ connection: name }, () =>
            runInInjectionContext(this.injector, () => run(context)),
          ),
        ),
      timing,
      log: this.log.child({ connection: name }),
      metricLabel,
      onDrop: () => this.metrics.dropped(metricLabel),
      previous:
        existing?.status.state === 'stopping' ? existing.ended : undefined,
    });
    this.connections.set(name, connection);
    void connection.ended.then(() => this.forgetLater(connection));
    return () => connection.stop();
  }

  /** How every connection is, including those that were stopped in the last 5 minutes. */
  status(): ConnectionStatus[];
  /** How one connection is. `undefined` if none with this name was started, or it was stopped more than 5 minutes ago. */
  status(name: string): ConnectionStatus | undefined;
  status(name?: string): ConnectionStatus[] | ConnectionStatus | undefined {
    return name === undefined
      ? [...this.connections.values()].map(({ status }) => status)
      : this.connections.get(name)?.status;
  }

  private forgetLater(connection: SupervisedConnection): void {
    const { name } = connection.status;
    setTimeout(() => {
      this.metrics.forgotten(connection.metricLabel);
      if (this.connections.get(name) === connection) {
        this.connections.delete(name);
      }
    }, REMEMBERED_FOR).unref();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.stopped = true;
    await Promise.all(
      [...this.connections.values()].map((connection) => connection.stop()),
    );
  }
}
