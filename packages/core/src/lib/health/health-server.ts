import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

import { onStart } from '../application/hooks.js';
import {
  type ConfigValues,
  defineConfig,
  provideConfig,
  provideTestConfig,
} from '../config/config-section.js';
import { integer, type Settings, string } from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { Logger } from '../logging/logger.js';
import { HealthService } from './health.js';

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
  private server?: Server;

  /** The bound address, once listening. */
  get address(): AddressInfo | null {
    const address = this.server?.address();
    return typeof address === 'object' && address !== null ? address : null;
  }

  async listen(): Promise<void> {
    if (this.server !== undefined) {
      return;
    }

    const server = createServer((request, response) => {
      this.handle(request, response).catch((error: unknown) => {
        this.log.error('Health request failed', { err: error });
        if (!response.headersSent) {
          response.writeHead(500);
        }
        response.end();
      });
    });
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.settings.port, this.settings.host, () => {
        server.off('error', reject);
        resolve();
      });
    });

    const { livenessPath, readinessPath } = this.settings;
    this.log.info('Health server listening', {
      port: this.address?.port,
      livenessPath,
      readinessPath,
      extraPaths: [...this.routes.keys()],
    });
  }

  async close(): Promise<void> {
    const { server } = this;
    if (server === undefined) {
      return;
    }
    this.server = undefined;

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    const { livenessPath, readinessPath } = this.settings;
    const probe = probeAt(pathname, livenessPath, readinessPath);

    const extra = probe === undefined ? this.routes.get(pathname) : undefined;
    if (
      extra !== undefined &&
      (request.method === 'GET' || request.method === 'HEAD')
    ) {
      const result = await extra.handle();
      response.writeHead(result.status, {
        'content-type': result.contentType,
        'cache-control': 'no-store',
      });
      response.end(request.method === 'HEAD' ? undefined : result.body);
      return;
    }

    if (
      probe === undefined ||
      (request.method !== 'GET' && request.method !== 'HEAD')
    ) {
      response.writeHead(404).end();
      return;
    }

    const report = await this.health[probe]();
    response.writeHead(report.status === 'up' ? 200 : 503, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    });
    response.end(
      request.method === 'HEAD' ? undefined : JSON.stringify(report),
    );
  }
}

/**
 * Serves liveness and readiness probes on their own port. List it first so
 * probes answer during startup. `settings` are defaults that the `health`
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
    onStart(async () => {
      await inject(HealthServer).listen();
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
