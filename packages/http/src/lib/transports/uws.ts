import { STATUS_CODES } from 'node:http';

import type * as UWS from 'uWebSockets.js';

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

const textDecoder = new TextDecoder();
const statusLines = new Map<number, string>();

function statusLine(status: number): string {
  let line = statusLines.get(status);
  if (line === undefined) {
    line = `${status} ${STATUS_CODES[status] ?? 'Unknown'}`;
    statusLines.set(status, line);
  }
  return line;
}

/**
 * uWebSockets.js only lets a request be read synchronously inside its
 * handler, so everything is copied out up front. How the body is read must
 * be settled before the handler returns too: `begin()`, called then, collects
 * it unless the engine asked to stream it (`stream()`) in the meantime.
 */
class UwsRequest extends HttpRequest {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly headers: Record<string, string | undefined> = {};
  /** Read up front: the response cannot be used once it is sent or aborted. */
  readonly remoteAddress: string;
  closeConnection = false;
  private bodyPromise: Promise<Uint8Array> | undefined;
  private queue: BodyQueue | undefined;
  private begun = false;

  constructor(
    request: UWS.HttpRequest,
    private readonly response: UWS.HttpResponse,
    private readonly sink: UwsSink,
    private readonly bodyLimit: number,
  ) {
    super();
    this.method = request.getCaseSensitiveMethod();
    this.path = request.getUrl();
    this.query = request.getQuery() ?? '';
    request.forEach((name, value) => {
      const existing = this.headers[name];
      this.headers[name] =
        existing === undefined ? value : `${existing}, ${value}`;
    });
    this.remoteAddress = textDecoder.decode(response.getRemoteAddressAsText());
  }

  /** Called when the handler returns: collects the body unless it is streamed. */
  begin(): void {
    this.begun = true;
    if (this.queue === undefined) {
      this.bodyPromise ??= this.collect(this.sink, this.bodyLimit);
    }
  }

  body(): Promise<Uint8Array> {
    if (this.queue !== undefined) {
      return rejected(
        new Error('This request body is streamed: read it from the upload.'),
      );
    }
    this.bodyPromise ??= this.collect(this.sink, this.bodyLimit);
    return this.bodyPromise;
  }

  override stream(limit: number): AsyncIterable<Uint8Array> {
    if (this.begun || this.bodyPromise !== undefined) {
      // Too late to stream it: read what was collected.
      return super.stream(limit);
    }
    const { response, sink } = this;
    const queue = new BodyQueue(limit, {
      pause: () => {
        if (sink.open) response.pause();
      },
      resume: () => {
        if (sink.open) response.resume();
      },
    });
    this.queue = queue;

    const length = this.headers['content-length'];
    const chunked = this.headers['transfer-encoding'] !== undefined;
    const declared = length === undefined ? 0 : Number(length);
    if (!chunked && !(declared > 0)) {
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
    sink.onAbort(() => queue.fail(clientDisconnected()));
    response.onData((chunk, isLast) => {
      // Copy: the buffer may not outlive this callback.
      queue.push(new Uint8Array(chunk.slice(0)));
      if (isLast) {
        if (!queue.failed) {
          this.closeConnection = false;
        }
        queue.end();
      }
    });
    return queue;
  }

  /** Reading must not stay paused once the response is being sent. */
  resumeReading(): void {
    if (this.sink.open && this.queue !== undefined && !this.queue.complete) {
      this.response.resume();
    }
  }

  private collect(sink: UwsSink, limit: number): Promise<Uint8Array> {
    const length = this.headers['content-length'];
    const chunked = this.headers['transfer-encoding'] !== undefined;
    const declared = length === undefined ? 0 : Number(length);

    if (!chunked && !(declared > 0)) {
      return Promise.resolve(EMPTY_BODY);
    }
    if (declared > limit) {
      this.closeConnection = true;
      return rejected(bodyTooLarge(limit));
    }

    return new Promise((resolve, reject) => {
      sink.onAbort(() => reject(clientDisconnected()));
      this.response.collectBody(limit, (body) => {
        if (body === null) {
          this.closeConnection = true;
          reject(bodyTooLarge(limit));
        } else {
          // Copy: the buffer may not outlive this callback.
          resolve(new Uint8Array(body.slice(0)));
        }
      });
    });
  }
}

/** A rejected promise that does not count as unhandled until someone awaits it. */
function rejected(error: Error): Promise<never> {
  const promise = Promise.reject(error);
  promise.catch(() => undefined);
  return promise;
}

class UwsSink implements ResponseSink {
  aborted = false;
  /** Set once the response is complete. */
  ended = false;
  upgrade?: (session: WebSocketSession) => void;
  request!: UwsRequest;
  private abortHandlers: (() => void)[] | undefined;

  constructor(private readonly response: UWS.HttpResponse) {
    response.onAborted(() => {
      this.aborted = true;
      for (const handler of this.abortHandlers ?? []) {
        handler();
      }
    });
  }

  onAbort(handler: () => void): void {
    (this.abortHandlers ??= []).push(handler);
  }

  /** Whether the response can still be used. */
  get open(): boolean {
    return !this.aborted && !this.ended;
  }

  send(
    status: number,
    headers: Readonly<Record<string, string>>,
    body: string | Uint8Array | undefined,
    head: boolean,
    cookies: readonly string[] = [],
  ): void {
    if (this.aborted) {
      return;
    }

    const { response } = this;
    this.request.resumeReading();
    let close = this.request.closeConnection;
    this.ended = true;

    response.cork(() => {
      response.writeStatus(statusLine(status));
      for (const name in headers) {
        if (name === 'connection') {
          // uWebSockets.js writes this header itself when closing.
          close ||= headers[name] === 'close';
        } else if (name !== 'content-length') {
          response.writeHeader(name, headers[name] as string);
        }
      }
      for (const cookie of cookies) {
        response.writeHeader('set-cookie', cookie);
      }

      if (body === undefined) {
        if (status === 204 || status === 304) {
          response.endWithoutBody(undefined, close);
        } else {
          response.end(undefined, close);
        }
      } else if (head) {
        const length =
          typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength;
        response.endWithoutBody(length, close);
      } else {
        response.end(body, close);
      }
    });
  }

  stream(
    status: number,
    headers: Readonly<Record<string, string>>,
    cookies: readonly string[] = [],
  ): ResponseStream {
    const { response } = this;
    this.request.resumeReading();
    let close = this.request.closeConnection;
    let waiting: (() => void) | undefined;
    const release = (): void => {
      const resolve = waiting;
      waiting = undefined;
      resolve?.();
    };

    if (!this.aborted) {
      response.cork(() => {
        response.writeStatus(statusLine(status));
        for (const name in headers) {
          if (name === 'connection') {
            close ||= headers[name] === 'close';
          } else if (name !== 'content-length') {
            response.writeHeader(name, headers[name] as string);
          }
        }
        for (const cookie of cookies) {
          response.writeHeader('set-cookie', cookie);
        }
      });
      // Called when the socket drains after write() reported backpressure.
      response.onWritable(() => {
        release();
        return true;
      });
      this.onAbort(release);
    }

    return {
      write: (chunk) => {
        if (this.aborted) {
          return undefined;
        }
        let drained = true;
        // write() switches the response to chunked transfer encoding.
        response.cork(() => {
          drained = response.write(chunk);
        });
        if (drained) {
          return undefined;
        }
        return new Promise<void>((resolve) => {
          waiting = resolve;
        });
      },
      end: () => {
        if (this.open) {
          this.ended = true;
          // Read again: a body still arriving may have arrived since.
          close ||= this.request.closeConnection;
          response.cork(() => response.end(undefined, close));
        }
      },
      destroy: () => {
        if (this.open) {
          this.ended = true;
          // Closes the connection at once; onAborted then runs.
          response.close();
        }
      },
    };
  }
}

/**
 * A transport on uWebSockets.js: native networking and HTTP parsing, much
 * faster than `node:http`. Throws if the native module cannot be loaded on
 * this platform or Node version.
 */
export async function uwsTransport(): Promise<Transport> {
  const uws: typeof UWS = await import('uWebSockets.js');

  return {
    name: 'uws',

    listen(
      options: TransportOptions,
      handler: RequestHandler,
    ): Promise<ListeningServer> {
      const app = uws.App();

      app.ws<{ session: WebSocketSession; closed: boolean }>('/*', {
        maxPayloadLength: options.websocket.maxPayload,
        // uWebSockets.js accepts 0 (off) or at least 8 seconds.
        idleTimeout:
          options.websocket.idleTimeout > 0
            ? Math.max(8, Math.round(options.websocket.idleTimeout / 1000))
            : 0,
        sendPingsAutomatically: true,
        upgrade: (response, request, context) => {
          const sink = new UwsSink(response);
          const uwsRequest = new UwsRequest(
            request,
            response,
            sink,
            options.bodyLimit,
          );
          sink.request = uwsRequest;
          const { headers } = uwsRequest;
          sink.upgrade = (session) => {
            if (sink.aborted) {
              session.abandon();
              return;
            }
            response.cork(() =>
              response.upgrade(
                { session, closed: false },
                headers['sec-websocket-key'] ?? '',
                // Select one offered subprotocol (the first, as ws does):
                // echoing the whole list makes browsers fail the handshake.
                headers['sec-websocket-protocol']?.split(',')[0]?.trim() ?? '',
                headers['sec-websocket-extensions'] ?? '',
                context,
              ),
            );
          };
          handler(uwsRequest, sink);
          uwsRequest.begin();
        },
        open: (ws) => {
          const state = ws.getUserData();
          const remoteAddress = textDecoder.decode(ws.getRemoteAddressAsText());
          const socket: TransportSocket = {
            remoteAddress,
            send: (message) =>
              !state.closed &&
              ws.send(message, typeof message !== 'string') !== 2,
            close: (code, reason) => {
              if (!state.closed) ws.end(code, reason);
            },
            subscribe: (topic) => {
              if (!state.closed) ws.subscribe(topic);
            },
            unsubscribe: (topic) => {
              if (!state.closed) ws.unsubscribe(topic);
            },
            publish: (topic, message) => {
              if (!state.closed)
                ws.publish(topic, message, typeof message !== 'string');
            },
          };
          state.session.opened(socket);
        },
        message: (ws, message, isBinary) => {
          // The buffer is only valid during this call: copy or decode it now.
          ws.getUserData().session.received(
            isBinary
              ? new Uint8Array(message.slice(0))
              : textDecoder.decode(message),
          );
        },
        close: (ws, code, message) => {
          const state = ws.getUserData();
          state.closed = true;
          state.session.closed(code, textDecoder.decode(message));
        },
      });

      app.any('/*', (response, request) => {
        const sink = new UwsSink(response);
        sink.request = new UwsRequest(
          request,
          response,
          sink,
          options.bodyLimit,
        );
        handler(sink.request, sink);
        sink.request.begin();
      });

      return new Promise((resolve, reject) => {
        const onListen = (socket: UWS.us_listen_socket | false): void => {
          if (socket === false) {
            app.close();
            reject(new Error(`Could not listen on port ${options.port}.`));
            return;
          }

          let listening: UWS.us_listen_socket | undefined = socket;
          const stopAccepting = (): void => {
            if (listening !== undefined) {
              uws.us_listen_socket_close(listening);
              listening = undefined;
            }
          };
          resolve({
            port: uws.us_socket_local_port(socket),
            stopAccepting,
            close() {
              stopAccepting();
              app.close();
              return Promise.resolve();
            },
            publish(topic, message) {
              app.publish(topic, message, typeof message !== 'string');
            },
          });
        };

        if (options.host === undefined) {
          app.listen(options.port, onListen);
        } else {
          app.listen(options.host, options.port, onListen);
        }
      });
    },
  };
}
