import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

import { onStart } from '../application/hooks.js';
import { defineConfig, provideConfig } from '../config/config-section.js';
import {
  integer,
  type Settings,
  settingsSchema,
  string,
} from '../config/settings-schema.js';
import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken, type ProvidedIn } from '../di/token.js';
import { Logger } from '../logging/logger.js';
import { HealthService } from './health.js';

export interface HealthServerOptions {
  /** Port to listen on. Defaults to 8081. Use 0 for a random port. */
  port?: number;
  /** Host to bind. Defaults to all interfaces. */
  host?: string;
  /** Path of the liveness probe. Defaults to `/livez`. */
  livenessPath?: string;
  /** Path of the readiness probe. Defaults to `/readyz`. */
  readinessPath?: string;
}

export const HEALTH_SERVER_OPTIONS = new InjectionToken<HealthServerOptions>(
  'HEALTH_SERVER_OPTIONS',
  { factory: () => ({}) },
);

const probePath = string(/^\/\S*$/, 'a path starting with "/"');
const healthShape = {
  port: integer(0, 65_535),
  host: string(/\S/, 'a host name or address'),
  livenessPath: probePath,
  readinessPath: probePath,
};

/** Settings under the `health` config section. */
export type HealthSettings = Settings<typeof healthShape>;

/**
 * The `health` config section, registered by `provideHealthServer()`. Its
 * values take precedence over the options passed in code.
 *
 * ```yaml
 * health:
 *   port: 9000
 *   readinessPath: /health/ready
 * ```
 */
export const HealthConfig = defineConfig('health', settingsSchema(healthShape));

/** An extra endpoint on the health server, such as `/metrics`. */
export interface HealthServerRoute {
  /** Exact path, such as `/metrics`. */
  readonly path: string;
  handle(): Promise<HealthServerResponse> | HealthServerResponse;
}

export interface HealthServerResponse {
  status: number;
  contentType: string;
  body: string;
}

/**
 * Extra endpoints served on the health server's port next to the probes.
 * Modules contribute them as multi providers.
 */
export const HEALTH_SERVER_ROUTES = new InjectionToken<HealthServerRoute[]>(
  'HEALTH_SERVER_ROUTES',
);

/**
 * A small HTTP server for Kubernetes probes, separate from the application's
 * own HTTP server. Probes answer 200 when up and 503 when down, with the
 * health report as JSON. It closes after shutdown hooks have run, so
 * readiness keeps reporting 503 while the application drains.
 */
export class HealthServer implements AsyncDisposable {
  static readonly providedIn: ProvidedIn = null;

  private readonly health = inject(HealthService);
  private readonly log = inject(Logger).child('health');
  private readonly routes = new Map(
    (inject(HEALTH_SERVER_ROUTES, { optional: true }) ?? []).map((route) => [
      route.path,
      route,
    ]),
  );
  private readonly options: HealthServerOptions = {
    ...inject(HEALTH_SERVER_OPTIONS),
    ...inject(HealthConfig, { optional: true }),
  };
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
      this.handle(request, response).catch(() => {
        if (!response.headersSent) {
          response.writeHead(500);
        }
        response.end();
      });
    });
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.options.port ?? 8081, this.options.host, () => {
        server.off('error', reject);
        resolve();
      });
    });

    const { livenessPath = '/livez', readinessPath = '/readyz' } = this.options;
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
      // Probe requests are short; do not wait for keep-alive connections.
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
    const { livenessPath = '/livez', readinessPath = '/readyz' } = this.options;
    const probe =
      pathname === livenessPath
        ? 'liveness'
        : pathname === readinessPath
          ? 'readiness'
          : undefined;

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
 * Serves liveness and readiness probes on their own port. List it first in
 * `providers` so probes answer while later start hooks are still running.
 * The `health` config section overrides `options`.
 *
 * ```yaml
 * livenessProbe:
 *   httpGet: { path: /livez, port: 8081 }
 * readinessProbe:
 *   httpGet: { path: /readyz, port: 8081 }
 * ```
 */
export function provideHealthServer(
  options: HealthServerOptions = {},
): Provider[] {
  return [
    provide(HEALTH_SERVER_OPTIONS, { useValue: options }),
    provideConfig(HealthConfig),
    HealthServer,
    onStart(() => inject(HealthServer).listen()),
  ];
}
