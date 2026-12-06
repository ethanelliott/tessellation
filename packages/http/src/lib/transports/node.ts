import {
  createServer,
  STATUS_CODES,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

import { type WebSocket as WsSocket, WebSocketServer } from 'ws';

import {
  HttpRequest,
  type ResponseSink,
  type ResponseStream,
} from '../request.js';
import type { TransportSocket, WebSocketSession } from '../websocket.js';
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
  readonly query: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** Set when the body was rejected, so the connection is closed after replying. */
  closeConnection = false;
  private bodyPromise: Promise<Uint8Array> | undefined;
  private streamed = false;

  constructor(
    private readonly raw: IncomingMessage,
    private readonly bodyLimit: number,
  ) {
    super();
    const url = raw.url ?? '/';
    const queryStart = url.indexOf('?');
    this.method = raw.method ?? 'GET';
    this.path = queryStart === -1 ? url : url.slice(0, queryStart);
    this.query = queryStart === -1 ? '' : url.slice(queryStart + 1);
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

  override stream(limit: number): AsyncIterable<Uint8Array> {
    if (this.bodyPromise !== undefined) {
      return super.stream(limit);
    }
    this.streamed = true;
    const { raw } = this;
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
    // Until the whole body has arrived, the connection cannot take another
    // request: close it after replying, unless the body is read to the end.
    this.closeConnection = true;
    if (declared > limit) {
      queue.fail(bodyTooLarge(limit));
      return queue;
    }

    raw.on('data', (chunk: Buffer) => {
      if (!queue.push(chunk)) {
        // Over the limit: stop reading; the connection closes after the 413.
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
            chunks.length === 1
              ? (chunks[0] as Buffer)
              : Buffer.concat(chunks, size),
          );
        }
      });
      raw.on('error', (error) => {
        if (!rejected) {
          rejected = true;
          reject(error);
        }
      });
    });
  }
}

class NodeSink implements ResponseSink {
  constructor(
    private readonly request: NodeRequest,
    private readonly response: ServerResponse,
  ) {}

  get aborted(): boolean {
    return this.response.destroyed;
  }

  onAbort(handler: () => void): void {
    this.response.once('close', () => {
      if (!this.response.writableFinished) {
        handler();
      }
    });
  }

  send(
    status: number,
    headers: Readonly<Record<string, string>>,
    body: string | Uint8Array | undefined,
    _head: boolean,
    cookies: readonly string[] = [],
  ): void {
    const { response } = this;
    const outgoing: Record<string, string | string[]> = { ...headers };
    if (cookies.length > 0) {
      outgoing['set-cookie'] = withCookies(headers['set-cookie'], cookies);
    }

    if (body !== undefined) {
      outgoing['content-length'] = String(
        typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength,
      );
    } else if (status !== 204 && status !== 304) {
      outgoing['content-length'] = '0';
    }
    if (this.request.closeConnection) {
      outgoing['connection'] = 'close';
    }

    // Node omits the body of responses to HEAD requests itself.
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
    // Without a content-length, Node uses chunked transfer encoding.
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

/** A `set-cookie` header set directly, followed by the reply's cookies. */
function withCookies(
  header: string | undefined,
  cookies: readonly string[],
): string[] {
  return header === undefined ? [...cookies] : [header, ...cookies];
}

/** Answers upgrade requests that are refused, directly on the socket. */
class UpgradeSink implements ResponseSink {
  upgrade?: (session: WebSocketSession) => void;

  constructor(private readonly socket: Socket) {}

  get aborted(): boolean {
    return this.socket.destroyed;
  }

  onAbort(handler: () => void): void {
    this.socket.once('close', handler);
  }

  send(
    status: number,
    headers: Readonly<Record<string, string>>,
    body: string | Uint8Array | undefined,
    _head: boolean,
    cookies: readonly string[] = [],
  ): void {
    const bytes = body === undefined ? Buffer.alloc(0) : Buffer.from(body);
    const lines = [`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}`];
    for (const [name, value] of Object.entries({
      ...headers,
      connection: 'close',
    })) {
      lines.push(`${name}: ${value}`);
    }
    for (const cookie of cookies) {
      lines.push(`set-cookie: ${cookie}`);
    }
    lines.push(`content-length: ${bytes.byteLength}`, '', '');
    this.socket.end(Buffer.concat([Buffer.from(lines.join('\r\n')), bytes]));
  }
}

/** A WebSocket from the `ws` package, with in-memory topics. */
class NodeSocket implements TransportSocket {
  private readonly subscriptions = new Set<string>();

  constructor(
    private readonly ws: WsSocket,
    private readonly topics: Map<string, Set<NodeSocket>>,
    readonly remoteAddress: string,
  ) {}

  send(message: string | Uint8Array): boolean {
    if (this.ws.readyState !== this.ws.OPEN) {
      return false;
    }
    this.ws.send(message);
    return true;
  }

  close(code?: number, reason?: string): void {
    this.ws.close(code, reason);
  }

  subscribe(topic: string): void {
    let members = this.topics.get(topic);
    if (members === undefined) {
      members = new Set();
      this.topics.set(topic, members);
    }
    members.add(this);
    this.subscriptions.add(topic);
  }

  unsubscribe(topic: string): void {
    this.topics.get(topic)?.delete(this);
    this.subscriptions.delete(topic);
  }

  publish(topic: string, message: string | Uint8Array): void {
    for (const member of this.topics.get(topic) ?? []) {
      if (member !== this) {
        member.send(message);
      }
    }
  }

  dispose(): void {
    for (const topic of [...this.subscriptions]) {
      this.unsubscribe(topic);
    }
  }
}

/** A transport on Node's built-in `node:http` server. No native code. */
export const nodeTransport: Transport = {
  name: 'node',

  listen(
    options: TransportOptions,
    handler: RequestHandler,
  ): Promise<ListeningServer> {
    const server = createServer((raw, response) => {
      const request = new NodeRequest(raw, options.bodyLimit);
      handler(request, new NodeSink(request, response));
    });
    server.keepAliveTimeout = options.keepAliveTimeout;
    // Node.js wants the headers timeout longer than the keep-alive timeout,
    // so a request arriving as an idle connection closes is not cut off.
    server.headersTimeout = Math.max(
      options.headersTimeout,
      options.keepAliveTimeout + 1000,
    );
    // Node.js wants it no shorter than the headers timeout, which it includes.
    server.requestTimeout =
      options.receiveTimeout > 0
        ? Math.max(options.receiveTimeout, server.headersTimeout)
        : 0;

    const sockets = new WebSocketServer({
      noServer: true,
      maxPayload: options.websocket.maxPayload,
    });
    const topics = new Map<string, Set<NodeSocket>>();
    server.on(
      'upgrade',
      (raw: IncomingMessage, socket: Socket, head: Buffer) => {
        // node:http removes its own error listener before 'upgrade'; without
        // one, a client resetting the connection while the upgrade is
        // checked (authentication, say) would crash the process.
        socket.on('error', () => socket.destroy());
        const request = new NodeRequest(raw, options.bodyLimit);
        const sink = new UpgradeSink(socket);
        sink.upgrade = (session) => {
          socket.once('close', () => session.abandon());
          sockets.handleUpgrade(raw, socket, head, (ws) => {
            // `ws` emits 'error' for protocol violations, such as a message
            // over maxPayload, then closes the connection itself. Unhandled,
            // the event would crash the process.
            ws.on('error', () => undefined);
            const transport = new NodeSocket(
              ws,
              topics,
              socket.remoteAddress ?? '',
            );
            ws.on('message', (data: Buffer, isBinary: boolean) => {
              session.received(
                isBinary ? new Uint8Array(data) : data.toString('utf8'),
              );
            });
            ws.on('close', (code: number, reason: Buffer) => {
              transport.dispose();
              session.closed(code, reason.toString('utf8'));
            });
            session.opened(transport);
          });
        };
        handler(request, sink);
      },
    );

    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port, options.host, () => {
        server.off('error', reject);
        resolve({
          port: (server.address() as AddressInfo).port,
          stopAccepting() {
            server.close();
            server.closeIdleConnections();
          },
          close() {
            for (const client of sockets.clients) {
              client.terminate();
            }
            sockets.close();
            return new Promise<void>((done) => {
              server.close(() => done());
              server.closeAllConnections();
            });
          },
          publish(topic, message) {
            for (const member of topics.get(topic) ?? []) {
              member.send(message);
            }
          },
        });
      });
    });
  },
};
