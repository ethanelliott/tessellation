import {
  createMcpHandler,
  type McpHttpHandler,
  McpServer,
} from '@modelcontextprotocol/server';
import {
  ApplicationConfig,
  AsyncContext,
  inject,
  InjectionToken,
  Logger,
  provide,
  type Provider,
} from '@tessellation/core';
import {
  forbidden,
  type HttpRequest,
  type Middleware,
  provideRoutes,
  type Reply,
  routes,
  type StreamBody,
} from '@tessellation/http';
import {
  HttpConfig,
  OriginList,
  RouteTools,
} from '@tessellation/http/integration';

import { registerTool } from './tools.js';
import { toReply, toRequest } from './web.js';

export interface McpOptions {
  /** Path of the endpoint, under the HTTP server's prefix. Defaults to `/mcp`. */
  path?: string;
  /** The server's name, shown to people. Defaults to `application.name`. */
  name?: string;
  /** The server's version. Defaults to `http.docs.version`. */
  version?: string;
  /** Tells a model what the server is for and how its tools fit together. */
  instructions?: string;
  /** Runs around every message, such as `authenticated()`. Tools run their route's own middleware as well. */
  middleware?: readonly Middleware[];
  /**
   * Adds resources, prompts or tools that are not routes to the server, with
   * the official SDK. Runs for each message, in the request's injection
   * context.
   */
  configure?: (server: McpServer) => void;
}

interface Exchange {
  readonly request: HttpRequest;
  readonly signal: AbortSignal;
}

/**
 * Serves the routes that set `tool` as the tools of a Model Context Protocol
 * server, at `/mcp`. Calling one sends a request through its middleware,
 * validation and error handling, with the headers the client sent, so it can
 * do what that client could do over HTTP and no more. Needs `provideHttp()`.
 *
 * @example
 * ```ts
 * const noteRoutes = routes('/notes', { tool: true }, (r) => [
 *   r.get('/', { name: 'list_notes', summary: 'List notes', handler }),
 * ]);
 *
 * providers: [
 *   provideRoutes(noteRoutes),
 *   provideMcp({ middleware: [authenticated()] }),
 *   provideHttp({ prefix: '/api' }),
 * ];
 * ```
 */
export function provideMcp(options: McpOptions = {}): Provider[] {
  const { path = '/mcp', middleware = [] } = options;
  const Endpoint = new InjectionToken<McpEndpoint>('McpEndpoint');
  return [
    provide(Endpoint, { useFactory: () => new McpEndpoint(options) }),
    provideRoutes(
      routes(path, { hidden: true, middleware }, (r) => [
        r.post('/', { handler: (context) => inject(Endpoint).answer(context) }),
      ]),
    ),
  ];
}

class McpEndpoint implements AsyncDisposable {
  private readonly tools = inject(RouteTools);
  private readonly origins = new OriginList(inject(HttpConfig).cors.origins);
  private readonly name: string;
  private readonly version: string;
  private readonly handler: McpHttpHandler;
  private readonly exchange = new AsyncContext<Exchange>('McpExchange');

  constructor(private readonly options: McpOptions) {
    const log = inject(Logger).child('mcp');
    this.name = options.name ?? inject(ApplicationConfig).name;
    this.version = options.version ?? inject(HttpConfig).docs.version;
    this.handler = createMcpHandler(
      () => this.createServer(this.exchange.require()),
      {
        onerror: (error) => {
          log.debug('Refused a message', { err: error });
        },
        logger: {},
      },
    );
  }

  async answer({
    request,
    signal,
  }: Exchange): Promise<Reply<StreamBody | string>> {
    this.checkOrigin(request);
    const message = await toRequest(request, signal);
    return this.exchange.run({ request, signal }, async () =>
      toReply(await this.handler.fetch(message)),
    );
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.handler.close();
  }

  private createServer(exchange: Exchange): McpServer {
    const { instructions, configure } = this.options;
    const server = new McpServer(
      { name: this.name, version: this.version },
      { ...(instructions === undefined ? {} : { instructions }) },
    );
    for (const tool of this.tools.list(exchange.request)) {
      registerTool(server, tool, (args) =>
        this.tools.call({ ...exchange, name: tool.name, args }),
      );
    }
    configure?.(server);
    return server;
  }

  private checkOrigin({ headers }: HttpRequest): void {
    const { origin } = headers;
    if (origin !== undefined && !this.origins.matches(origin)) {
      throw forbidden(
        `The origin ${origin} may not use this MCP server. List it in http.cors.origins.`,
        { code: 'origin_not_allowed' },
      );
    }
  }
}
