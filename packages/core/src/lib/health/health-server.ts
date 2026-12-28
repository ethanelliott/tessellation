import type { AddressInfo } from 'node:net';

import { onStartBeforeOthers } from '../application/hooks.js';
import {
  type ConfigValues,
  defineConfig,
  provideConfig,
  provideTestConfig,
} from '../config/config-section.js';
import { integer } from '../config/numeric-settings.js';
import { type Settings, string } from '../config/settings-schema.js';
import { dependsOn } from '../di/depends-on.js';
import { inject } from '../di/inject.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { Logger } from '../logging/logger.js';
import { supervisedProcess } from '../processes/supervised-process.js';
import { HealthService } from './health.js';
import { ProbeListener } from './probe-listener.js';

const probePath = string(/^\/\S*$/, 'a path starting with "/"');
const healthShape = {
  /** Port to listen on; 0 picks a free port. */
  port: integer(0, 65_535).default(8081),
  /** Interface to bind. Defaults to all interfaces. */
  host: string(/\S/, 'a host name or address'),
  /** Path of the liveness probe. */
  livenessPath: probePath.default('/livez'),
  /** Path of the readiness probe. */
  readinessPath: probePath.default('/readyz'),
};

/** Settings under the `health` config section. */
export type HealthSettings = Settings<typeof healthShape>;

/** The `health` config section. */
export const HealthConfig = defineConfig('health', healthShape, {
  registeredBy: 'provideHealthServer()',
});

/** An extra endpoint on the health server, such as `/metrics`. */
export interface HealthServerRoute {
  /** Exact path, such as `/metrics`. */
  readonly path: string;
  handle: () => Promise<HealthServerResponse> | HealthServerResponse;
}

export interface HealthServerResponse {
  status: number;
  contentType: string;
  body: string;
}

/** Extra endpoints on the health server, as multi providers. */
export const HEALTH_SERVER_ROUTES = new InjectionToken<HealthServerRoute[]>(
  'HEALTH_SERVER_ROUTES',
);

/** An HTTP server for probes: 200 when up, 503 when down, with the report as JSON. */
export class HealthServer implements AsyncDisposable {
  private readonly health = inject(HealthService);
  private readonly log = inject(Logger).child('health');
  private readonly routes = new Map(
    (inject(HEALTH_SERVER_ROUTES, { optional: true }) ?? []).map((route) => [
      route.path,
      route,
    ]),
  );
  private readonly settings = inject(HealthConfig);
  private readonly listener = new ProbeListener(
    (path) => this.answer(path),
    this.log,
  );
  private listening = false;

  /** The bound address, once listening. Null in one of several `application.processes`, which share a server. */
  get address(): AddressInfo | null {
    return this.listener.address;
  }

  async listen(): Promise<void> {
    if (this.listening) {
      return;
    }
    this.listening = true;
    const supervised = supervisedProcess();
    if (supervised !== undefined) {
      supervised.onAsk((path) => this.answer(path));
      return;
    }
    await this.listener.listen(this.settings);

    const { livenessPath, readinessPath } = this.settings;
    this.log.info('Health server listening', {
      port: this.address?.port,
      livenessPath,
      readinessPath,
      extraPaths: [...this.routes.keys()],
    });
  }

  async close(): Promise<void> {
    this.listening = false;
    await this.listener.close();
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  private async answer(
    path: string,
  ): Promise<HealthServerResponse | undefined> {
    const { livenessPath, readinessPath } = this.settings;
    const probe = probeAt(path, livenessPath, readinessPath);
    if (probe === undefined) {
      return this.routes.get(path)?.handle();
    }
    const report = await this.health[probe]();
    return {
      status: report.status === 'up' ? 200 : 503,
      contentType: 'application/json',
      body: JSON.stringify(report),
    };
  }
}

dependsOn(HealthServer, HealthConfig);

/**
 * Serves liveness and readiness probes on their own port. Wherever it is
 * listed, it starts before everything else, so probes answer while the rest
 * starts. `settings` are defaults that the `health`
 * config section overrides. In `createTestApplication()` it listens on a free
 * port on `127.0.0.1`.
 *
 * ```ts
 * provideHealthServer({ port: 9000 })
 * ```
 */
export function provideHealthServer(
  settings?: ConfigValues<typeof HealthConfig>,
): Provider[] {
  return [
    provideConfig(HealthConfig, settings),
    provideTestConfig(HealthConfig, { port: 0, host: '127.0.0.1' }),
    HealthServer,
    onStartBeforeOthers(async () => {
      await inject(HealthServer).listen();
      return undefined;
    }),
  ];
}

function probeAt(
  pathname: string,
  livenessPath: string,
  readinessPath: string,
): 'liveness' | 'readiness' | undefined {
  if (pathname === livenessPath) {
    return 'liveness';
  }
  return pathname === readinessPath ? 'readiness' : undefined;
}
