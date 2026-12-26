import cluster from 'node:cluster';
import { createServer, type IncomingMessage } from 'node:http';
import {
  createSecureServer,
  type Http2SecureServer,
  Http2ServerRequest,
  Http2ServerResponse,
  type Http2Session,
} from 'node:http2';
import { createServer as createHttpsServer } from 'node:https';
import type {
  AddressInfo,
  ListenOptions,
  Server as NetServer,
  Socket,
} from 'node:net';

import type { Certificate } from './certificate.js';
import { Http2Sink, limitReceiving } from './http2-exchange.js';
import { NodeRequest } from './node-request.js';
import { NodeSink } from './node-sink.js';
import { NodeWebSockets } from './node-websocket.js';
import type {
  ListeningServer,
  RequestHandler,
  Transport,
  TransportOptions,
} from './transport.js';

const MAX_STREAMS = 256;
const FLUSH_GRACE = 500;

type AnyServer = NetServer & {
  keepAliveTimeout?: number;
  headersTimeout?: number;
  requestTimeout?: number;
  closeIdleConnections?: () => void;
  setSecureContext?: (certificate: Certificate) => void;
};

/** A transport on Node's built-in `node:http` server, or `node:http2` over TLS. No native code. */
export const nodeTransport: Transport = {
  name: 'node',

  listen(
    options: TransportOptions,
    handler: RequestHandler,
  ): Promise<ListeningServer> {
    const server = createAnyServer(options, handler);
    applyTimeouts(server, options);
    const webSockets = new NodeWebSockets(options.websocket);
    server.on(
      'upgrade',
      (raw: IncomingMessage, socket: Socket, head: Buffer) => {
        socket.on('error', () => socket.destroy());
        const request = new NodeRequest(raw);
        handler(request, webSockets.sink({ raw, socket, head }));
      },
    );
    const sockets = trackSockets(server);

    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(listenOptions(options), () => {
        server.off('error', reject);
        const port = boundPort(server.address(), options.port);
        resolve(listening({ server, webSockets, sockets, port }));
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

function createAnyServer(
  options: TransportOptions,
  handler: RequestHandler,
): AnyServer {
  const { tls, sendTimeout } = options;
  if (tls === undefined) {
    return createServer((raw, response) => {
      const request = new NodeRequest(raw);
      handler(request, new NodeSink(request, response, sendTimeout));
    });
  }
  if (!tls.http2) {
    return createHttpsServer(tls.certificate, (raw, response) => {
      const request = new NodeRequest(raw);
      handler(request, new NodeSink(request, response, sendTimeout));
    });
  }
  return createHttp2Server(tls.certificate, options, handler);
}

function createHttp2Server(
  certificate: Certificate,
  { keepAliveTimeout, receiveTimeout, sendTimeout }: TransportOptions,
  handler: RequestHandler,
): AnyServer {
  const server = createSecureServer(
    {
      ...certificate,
      allowHTTP1: true,
      settings: { maxConcurrentStreams: MAX_STREAMS },
    },
    (raw, response) => {
      const request = new NodeRequest(raw);
      if (
        raw instanceof Http2ServerRequest &&
        response instanceof Http2ServerResponse
      ) {
        limitReceiving(raw.stream, receiveTimeout);
        handler(
          request,
          new Http2Sink(request, raw.stream, {
            timeout: sendTimeout,
            connection: connections.of(raw.stream.session),
          }),
        );
      } else {
        handler(request, new NodeSink(request, response, sendTimeout));
      }
    },
  );
  const connections = new SessionConnections(server);
  server.on('session', (session) => {
    session.setTimeout(keepAliveTimeout, () => session.close());
  });
  return server;
}

class SessionConnections {
  private readonly sockets = new WeakMap<Http2Session, Socket>();
  private accepted: Socket | undefined;

  constructor(server: Http2SecureServer) {
    server.prependListener('secureConnection', (socket) => {
      this.accepted = socket;
    });
    server.on('session', (session) => {
      if (this.accepted !== undefined) {
        this.sockets.set(session, this.accepted);
        this.accepted = undefined;
      }
    });
  }

  of(session: Http2Session | undefined): Socket | undefined {
    return session === undefined ? undefined : this.sockets.get(session);
  }
}

function applyTimeouts(server: AnyServer, options: TransportOptions): void {
  server.keepAliveTimeout = options.keepAliveTimeout;
  server.headersTimeout = Math.max(
    options.headersTimeout,
    options.keepAliveTimeout + 1000,
  );
  server.requestTimeout =
    options.receiveTimeout > 0
      ? Math.max(options.receiveTimeout, server.headersTimeout)
      : 0;
}

function trackSockets(server: AnyServer): ReadonlySet<Socket> {
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  return sockets;
}

interface Running {
  readonly server: AnyServer;
  readonly webSockets: NodeWebSockets;
  readonly sockets: ReadonlySet<Socket>;
  readonly port: number;
}

function listening({
  server,
  webSockets,
  sockets,
  port,
}: Running): ListeningServer {
  return {
    port,
    replaceCertificate: (certificate) => server.setSecureContext?.(certificate),
    stopAccepting() {
      server.close();
      server.closeIdleConnections?.();
    },
    close() {
      webSockets.close();
      const destroy = (): void => {
        for (const socket of sockets) {
          socket.destroy();
        }
      };
      return new Promise<void>((done) => {
        const timer = setTimeout(destroy, FLUSH_GRACE);
        server.close(() => {
          clearTimeout(timer);
          done();
        });
        if (server.setSecureContext === undefined) {
          destroy();
        }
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
