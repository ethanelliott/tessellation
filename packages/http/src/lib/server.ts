import {
  inject,
  InjectionToken,
  Injector,
  Logger,
  onShutdown,
  onStart,
  provide,
  provideConfig,
  type ProvidedIn,
  type Provider,
} from '@tessellation/core';

import { compileRoutes } from './compile.js';
import { HttpConfig, type HttpSettings } from './config.js';
import { CorsPolicy } from './cors.js';
import { docsRoutes } from './docs.js';
import { HttpEngine } from './engine.js';
import type { Middleware, RouteTree } from './routes.js';
import { nodeTransport } from './transports/node.js';
import type { ListeningServer, Transport } from './transports/transport.js';

export interface HttpOptions extends Omit<HttpSettings, 'docs' | 'cors'> {
  /** Route trees to serve. */
  routes: readonly RouteTree[];
  /** Path prefix for every route, such as `/api`. */
  prefix?: string;
  /** Middleware for every route, outermost first. */
  middleware?: readonly Middleware[];
  docs?: HttpSettings['docs'];
  /** Cross-origin resource sharing; off unless origins are given. */
  cors?: HttpSettings['cors'];
}

export const HTTP_OPTIONS = new InjectionToken<HttpOptions>('HTTP_OPTIONS');

const DEFAULT_BODY_LIMIT = 1024 * 1024;

/**
 * The HTTP server. Starts listening in a start hook; on shutdown it stops
 * accepting connections, lets in-flight requests finish (asking clients to
 * close their connections), then closes what is left.
 */
export class HttpServer implements AsyncDisposable {
  static readonly providedIn: ProvidedIn = null;

  /** Code options with the `http` config section applied on top. */
  readonly options: HttpOptions;
  private readonly injector = inject(Injector);
  private readonly log = inject(Logger).child('http');
  private engine: HttpEngine | undefined;
  private server: ListeningServer | undefined;
  private transportName: string | undefined;

  constructor() {
    const code = inject(HTTP_OPTIONS);
    const config = inject(HttpConfig, { optional: true }) ?? {};
    this.options = {
      ...code,
      ...config,
      docs: { ...code.docs, ...config.docs },
      cors: { ...code.cors, ...config.cors },
    };
  }

  /** The bound port, once listening. */
  get port(): number | undefined {
    return this.server?.port;
  }

  /** The transport in use, once listening: `uws` or `node`. */
  get transport(): string | undefined {
    return this.transportName;
  }

  async listen(): Promise<void> {
    if (this.server !== undefined) {
      return;
    }

    const { options } = this;
    const routes = compileRoutes(options.routes, {
      prefix: options.prefix,
      middleware: options.middleware,
    });
    const docs = options.docs ?? {};
    const docsPath = docs.path ?? '/docs';
    const docsEnabled = docs.enabled ?? true;
    if (docsEnabled) {
      routes.push(
        ...docsRoutes(routes, {
          path: docsPath,
          title: docs.title ?? 'API',
          version: docs.version ?? '1.0.0',
          ...(docs.description === undefined
            ? {}
            : { description: docs.description }),
        }),
      );
    }
    this.engine = new HttpEngine(routes, {
      injector: this.injector,
      logger: this.log,
      accessLog: options.accessLog ?? false,
      cors: new CorsPolicy(options.cors ?? {}),
    });

    const transport = await this.selectTransport();
    this.transportName = transport.name;
    this.server = await transport.listen(
      {
        port: options.port ?? 8080,
        host: options.host,
        bodyLimit: options.bodyLimit ?? DEFAULT_BODY_LIMIT,
      },
      this.engine.handle,
    );

    this.log.info('HTTP server listening', {
      port: this.server.port,
      transport: transport.name,
      routes: routes.length,
      docs: docsEnabled ? docsPath : false,
    });
  }

  /** Graceful close: stop accepting, drain in-flight requests, close connections. */
  async close(): Promise<void> {
    const { server, engine } = this;
    if (server === undefined || engine === undefined) {
      return;
    }

    engine.closing = true;
    server.stopAccepting();
    if (engine.pending > 0) {
      this.log.info('Waiting for in-flight requests', {
        pending: engine.pending,
      });
      await engine.drain();
    }
    await this.forceClose();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.forceClose();
  }

  private async forceClose(): Promise<void> {
    const { server } = this;
    if (server === undefined) {
      return;
    }
    this.server = undefined;
    await server.close();
  }

  private async selectTransport(): Promise<Transport> {
    const choice = this.options.transport ?? 'auto';
    if (choice === 'node') {
      return nodeTransport;
    }

    try {
      const { uwsTransport } = await import('./transports/uws.js');
      return await uwsTransport();
    } catch (error) {
      if (choice === 'uws') {
        throw new Error('The uws transport could not be loaded.', {
          cause: error,
        });
      }
      this.log.warn('uWebSockets.js is unavailable; using node:http', {
        err: error,
      });
      return nodeTransport;
    }
  }
}

/**
 * Serves routes over HTTP for the lifetime of the application.
 *
 * ```ts
 * provideHttp({ prefix: '/api', routes: [userRoutes] })
 * ```
 */
export function provideHttp(options: HttpOptions): Provider[] {
  return [
    provide(HTTP_OPTIONS, { useValue: options }),
    provideConfig(HttpConfig),
    HttpServer,
    onStart(() => inject(HttpServer).listen()),
    onShutdown(() => inject(HttpServer).close()),
  ];
}
