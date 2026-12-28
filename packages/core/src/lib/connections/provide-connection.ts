import { onStart } from '../application/hooks.js';
import { inject } from '../di/inject.js';
import type { Provider } from '../di/provider.js';
import { readinessCheck } from '../health/health.js';
import { type ConnectionDefinition, timingOf } from './connection.js';
import { Connections } from './connections.js';

export interface ProvidedConnection extends ConnectionDefinition {
  /** Whether the application is only ready while the connection is up. Defaults to false. */
  readonly readiness?: boolean;
}

/**
 * Keeps a connection for as long as the application runs, such as a WebSocket
 * to another service or a serial port. When it drops, it is connected again,
 * after a wait that grows while that fails.
 *
 * ```ts
 * provideConnection({
 *   name: 'sensor-feed',
 *   silentAfter: '2m',
 *   run: async ({ signal, up, alive }) => {
 *     await using feed = await connect({ signal });
 *     up();
 *     for await (const message of feed) {
 *       alive();
 *       await inject(Readings).save(message);
 *     }
 *   },
 * })
 * ```
 */
export function provideConnection(connection: ProvidedConnection): Provider[] {
  const { name, readiness = false } = connection;
  timingOf(connection);
  return [
    onStart(() => inject(Connections).start(connection), { commands: false }),
    ...(readiness
      ? [readinessCheck(`connection:${name}`, () => requireUp(name))]
      : []),
  ];
}

function requireUp(name: string): void {
  const status = inject(Connections).status(name);
  if (status?.state !== 'up') {
    throw new Error(`It is ${status?.state ?? 'not started'}, not up.`);
  }
}
