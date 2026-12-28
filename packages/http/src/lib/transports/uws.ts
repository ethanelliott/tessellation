import type {
  App,
  HttpResponse,
  SSLApp,
  TemplatedApp,
  us_listen_socket,
  us_listen_socket_close,
  us_socket_local_port,
  HttpRequest as UwsHttpRequest,
  WebSocket,
  WebSocketBehavior,
} from 'uWebSockets.js';

import type { TransportSocket, WebSocketSession } from '../websocket.js';
import type {
  ListeningServer,
  RequestHandler,
  Transport,
  TransportOptions,
  TransportTls,
} from './transport.js';
import { exchange, textDecoder } from './uws-http.js';

interface UwsModule {
  readonly App: typeof App;
  readonly SSLApp: typeof SSLApp;
  readonly us_listen_socket_close: typeof us_listen_socket_close;
  readonly us_socket_local_port: typeof us_socket_local_port;
}

interface SocketState {
  readonly session: WebSocketSession;
  closed: boolean;
}

/**
 * A transport on uWebSockets.js: native networking and HTTP parsing, much
 * faster than `node:http`. Throws if the application has not installed it, or
 * it cannot be loaded on this platform or Node version.
 */
export async function uwsTransport(): Promise<Transport> {
  const uws: UwsModule = await import('uWebSockets.js');

  return {
    name: 'uws',

    listen(
      options: TransportOptions,
      handler: RequestHandler,
    ): Promise<ListeningServer> {
      const app = createApp(uws, options.tls);
      app.ws<SocketState>('/*', webSocketBehavior(options, handler));
      app.any('/*', (response, request) => {
        const sink = exchange(request, response);
        handler(sink.request, sink);
        sink.request.returned();
      });
      return listen(uws, app, options);
    },
  };
}

function createApp(
  uws: UwsModule,
  tls: TransportTls | undefined,
): TemplatedApp {
  if (tls === undefined) {
    return uws.App();
  }
  const { certFile, keyFile, passphrase } = tls.files;
  return uws.SSLApp({
    cert_file_name: certFile,
    key_file_name: keyFile,
    ...(passphrase === undefined ? {} : { passphrase }),
  });
}

function webSocketBehavior(
  options: TransportOptions,
  handler: RequestHandler,
): WebSocketBehavior<SocketState> {
  const { maxPayload, maxBackpressure, idleTimeout } = options.websocket;
  return {
    maxPayloadLength: maxPayload,
    maxBackpressure,
    idleTimeout:
      idleTimeout > 0 ? Math.max(8, Math.round(idleTimeout / 1000)) : 0,
    sendPingsAutomatically: true,
    upgrade: (response, request, context) => {
      upgrade({ response, request, context }, options, handler);
    },
    open: (ws) => {
      ws.getUserData().session.opened(socketFacade(ws));
    },
    message: (ws, message, isBinary) => {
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
  };
}

interface UpgradeRequest {
  readonly response: HttpResponse;
  readonly request: UwsHttpRequest;
  readonly context: Parameters<HttpResponse['upgrade']>[4];
}

function upgrade(
  { response, request, context }: UpgradeRequest,
  options: TransportOptions,
  handler: RequestHandler,
): void {
  const sink = exchange(request, response);
  const { headers } = sink.request;
  sink.request.copy();
  sink.request.begin();
  sink.upgrade = (session) => {
    if (sink.aborted) {
      session.abandon();
      return;
    }
    response.cork(() =>
      response.upgrade<SocketState>(
        { session, closed: false },
        headers['sec-websocket-key'] ?? '',
        session.protocol,
        headers['sec-websocket-extensions'] ?? '',
        context,
      ),
    );
  };
  handler(sink.request, sink);
  sink.request.returned();
}

function socketFacade(ws: WebSocket<SocketState>): TransportSocket {
  const state = ws.getUserData();
  return {
    remoteAddress: textDecoder.decode(ws.getRemoteAddressAsText()),
    send: (message) =>
      !state.closed && ws.send(message, typeof message !== 'string') !== 2,
    close: (code, reason) => {
      if (!state.closed) {
        ws.end(code, reason);
      }
    },
  };
}

function listen(
  uws: UwsModule,
  app: TemplatedApp,
  options: TransportOptions,
): Promise<ListeningServer> {
  return new Promise((resolve, reject) => {
    const onListen = (socket: us_listen_socket | false): void => {
      if (socket === false) {
        app.close();
        reject(new Error(`Could not listen on port ${options.port}.`));
        return;
      }
      resolve(listening(uws, app, socket));
    };
    if (options.host === undefined) {
      app.listen(options.port, onListen);
    } else {
      app.listen(options.host, options.port, onListen);
    }
  });
}

function listening(
  uws: UwsModule,
  app: TemplatedApp,
  socket: us_listen_socket,
): ListeningServer {
  const state: { socket: us_listen_socket | undefined } = { socket };
  const stopAccepting = (): void => {
    if (state.socket !== undefined) {
      uws.us_listen_socket_close(state.socket);
      state.socket = undefined;
    }
  };
  return {
    port: uws.us_socket_local_port(socket),
    stopAccepting,
    close() {
      stopAccepting();
      app.close();
      return Promise.resolve();
    },
  };
}
