import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

import { HttpError } from '../errors.js';
import { HttpRequest, type ResponseSink } from '../request.js';
import {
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
    this.bodyPromise ??= this.readBody();
    return this.bodyPromise;
  }

  private readBody(): Promise<Uint8Array> {
    const { raw, bodyLimit } = this;
    const declared = Number(raw.headers['content-length'] ?? Number.NaN);

    if (declared > bodyLimit) {
      this.closeConnection = true;
      return Promise.reject(tooLarge(bodyLimit));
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
          reject(tooLarge(bodyLimit));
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

function tooLarge(limit: number): HttpError {
  return new HttpError(
    413,
    `The request body exceeds the limit of ${limit} bytes.`,
  );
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
  ): void {
    const { response } = this;
    const outgoing: Record<string, string> = { ...headers };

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
            return new Promise<void>((done) => {
              server.close(() => done());
              server.closeAllConnections();
            });
          },
        });
      });
    });
  },
};
