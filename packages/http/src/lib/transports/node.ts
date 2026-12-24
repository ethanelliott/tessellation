import cluster from 'node:cluster';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo, ListenOptions, Socket } from 'node:net';

import {
  HttpRequest,
  type OutgoingResponse,
  type ResponseSink,
  type ResponseStream,
} from '../request.js';
import { NodeWebSockets } from './node-websocket.js';
import {
  BodyQueue,
  bodyTooLarge,
  clientDisconnected,
  EMPTY_BODY,
  type ListeningServer,
  type RequestHandler,
  type Transport,
  type TransportOptions,
} from './transport.js';

class NodeRequest extends HttpRequest {
  readonly method: string;
  readonly path: string;
  readonly queryString: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  closeConnection = false;
  private bodyPromise: Promise<Uint8Array> | undefined;
  private streamed = false;

  constructor(private readonly raw: IncomingMessage) {
    super();
    const url = raw.url ?? '/';
    const queryStart = url.indexOf('?');
    this.method = raw.method ?? 'GET';
    this.path = queryStart === -1 ? url : url.slice(0, queryStart);
    this.queryString = queryStart === -1 ? '' : url.slice(queryStart + 1);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Node joins repeated request headers into one string; only set-cookie, a response header, is an array.
    this.headers = raw.headers as Record<string, string | undefined>;
  }

  get remoteAddress(): string {
    return this.raw.socket.remoteAddress ?? '';
  }

  body(): Promise<Uint8Array> {
    if (this.streamed) {
      return Promise.reject(
        new Error('This request body is streamed: read it from the upload.'),
      );
    }
    this.bodyPromise ??= this.readBody();
    return this.bodyPromise;
  }

  override stream(): AsyncIterable<Uint8Array> {
    if (this.bodyPromise !== undefined) {
      return super.stream();
    }
    this.streamed = true;
    const { raw, bodyLimit: limit } = this;
    const queue = new BodyQueue(limit, {
      pause: () => raw.pause(),
      resume: () => raw.resume(),
    });
    const declared = Number(raw.headers['content-length'] ?? Number.NaN);
    if (
      declared === 0 ||
      (Number.isNaN(declared) && raw.headers['transfer-encoding'] === undefined)
    ) {
      queue.end();
      return queue;
    }
    this.closeConnection = true;
    if (declared > limit) {
      queue.fail(bodyTooLarge(limit));
      return queue;
    }
    if (raw.destroyed) {
      queue.fail(clientDisconnected());
      return queue;
    }

    raw.on('data', (chunk: Buffer) => {
      if (!queue.push(chunk)) {
        raw.pause();
      }
    });
    raw.on('end', () => {
      if (!queue.failed) {
        this.closeConnection = false;
      }
      queue.end();
    });
    raw.on('error', () => queue.fail(clientDisconnected()));
    raw.on('close', () => queue.fail(clientDisconnected()));
    return queue;
  }

  private readBody(): Promise<Uint8Array> {
    const { raw, bodyLimit } = this;
    const declared = Number(raw.headers['content-length'] ?? Number.NaN);

    if (declared > bodyLimit) {
      this.closeConnection = true;
      return Promise.reject(bodyTooLarge(bodyLimit));
    }
    if (
      declared === 0 ||
      (Number.isNaN(declared) && raw.headers['transfer-encoding'] === undefined)
    ) {
      return Promise.resolve(EMPTY_BODY);
    }
    if (raw.destroyed) {
      return Promise.reject(clientDisconnected());
    }

    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let rejected = false;

      raw.on('data', (chunk: Buffer) => {
        if (rejected) {
          return;
        }
        size += chunk.byteLength;
        if (size > bodyLimit) {
          rejected = true;
          this.closeConnection = true;
          chunks.length = 0;
          reject(bodyTooLarge(bodyLimit));
          return;
        }
        chunks.push(chunk);
      });
      raw.on('end', () => {
        if (!rejected) {
          resolve(
            chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size),
          );
        }
      });
      raw.on('error', () => reject(clientDisconnected()));
      raw.on('close', () => reject(clientDisconnected()));
    });
  }
}

class NodeSink implements ResponseSink {
  constructor(
    private readonly request: NodeRequest,
    private readonly response: ServerResponse,
  ) {}

  get aborted(): boolean {
    return this.response.destroyed && !this.response.writableFinished;
  }

  onAbort(handler: () => void): void {
    this.response.once('close', () => {
      if (!this.response.writableFinished) {
        handler();
      }
    });
  }

  send({ status, headers, body, head, cookies = [] }: OutgoingResponse): void {
    const { response } = this;
    const outgoing: Record<string, string | string[]> = { ...headers };
    if (cookies.length > 0) {
      outgoing['set-cookie'] = withCookies(headers['set-cookie'], cookies);
    }

    if (body !== undefined) {
      outgoing['content-length'] = String(
        typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength,
      );
    } else if (status !== 204 && status !== 304 && !head) {
      outgoing['content-length'] = '0';
    }
    if (this.request.closeConnection) {
      outgoing['connection'] = 'close';
    }

    response.writeHead(status, outgoing);
    response.end(body);
  }

  stream(
    status: number,
    headers: Readonly<Record<string, string>>,
    cookies: readonly string[] = [],
  ): ResponseStream {
    const { response } = this;
    const outgoing: Record<string, string | string[]> = { ...headers };
    if (cookies.length > 0) {
      outgoing['set-cookie'] = withCookies(headers['set-cookie'], cookies);
    }
    if (this.request.closeConnection) {
      outgoing['connection'] = 'close';
    }
    response.writeHead(status, outgoing);
    response.flushHeaders();

    return {
      write(chunk) {
        if (response.destroyed || response.write(chunk)) {
          return undefined;
        }
        return new Promise((resolve) => {
          const done = (): void => {
            response.off('drain', done);
            response.off('close', done);
            resolve();
          };
          response.on('drain', done);
          response.on('close', done);
        });
      },
      end() {
        if (!response.destroyed) {
          response.end();
        }
      },
      destroy() {
        response.destroy();
      },
    };
  }
}

function withCookies(
  header: string | undefined,
  cookies: readonly string[],
): string[] {
  return header === undefined ? [...cookies] : [header, ...cookies];
}

/** A transport on Node's built-in `node:http` server. No native code. */
export const nodeTransport: Transport = {
  name: 'node',

  listen(
    options: TransportOptions,
    handler: RequestHandler,
  ): Promise<ListeningServer> {
    const server = createHttpServer(options, handler);
    const webSockets = new NodeWebSockets(options.websocket);
    server.on(
      'upgrade',
      (raw: IncomingMessage, socket: Socket, head: Buffer) => {
        socket.on('error', () => socket.destroy());
        const request = new NodeRequest(raw);
        handler(request, webSockets.sink({ raw, socket, head }));
      },
    );

    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(listenOptions(options), () => {
        server.off('error', reject);
        const port = boundPort(server.address(), options.port);
        resolve(listening(server, webSockets, port));
      });
    });
  },
};

function listenOptions({ port, host }: TransportOptions): ListenOptions {
  const ownSocket =
    cluster.isWorker && process.platform === 'linux' && port !== 0;
  return ownSocket
    ? { port, host, exclusive: true, reusePort: true }
    : { port, host };
}

function createHttpServer(
  options: TransportOptions,
  handler: RequestHandler,
): Server {
  const server = createServer((raw, response) => {
    const request = new NodeRequest(raw);
    handler(request, new NodeSink(request, response));
  });
  server.keepAliveTimeout = options.keepAliveTimeout;
  server.headersTimeout = Math.max(
    options.headersTimeout,
    options.keepAliveTimeout + 1000,
  );
  server.requestTimeout =
    options.receiveTimeout > 0
      ? Math.max(options.receiveTimeout, server.headersTimeout)
      : 0;
  return server;
}

function listening(
  server: Server,
  webSockets: NodeWebSockets,
  port: number,
): ListeningServer {
  return {
    port,
    stopAccepting() {
      server.close();
      server.closeIdleConnections();
    },
    close() {
      webSockets.close();
      return new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    },
  };
}

function boundPort(
  address: AddressInfo | string | null,
  fallback: number,
): number {
  return typeof address === 'object' && address !== null
    ? address.port
    : fallback;
}
