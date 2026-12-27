import type { WebSocketSession } from '../websocket.js';

interface BunSocketData {
  readonly session: WebSocketSession;
  closed: boolean;
}

export interface BunWebSocket {
  readonly data: BunSocketData;
  readonly remoteAddress: string;
  send: (message: string | Uint8Array) => number;
  close: (code?: number, reason?: string) => void;
  getBufferedAmount: () => number;
}

export interface BunServer {
  readonly port: number;
  requestIP: (request: Request) => { readonly address: string } | null;
  timeout: (request: Request, seconds: number) => void;
  upgrade: (
    request: Request,
    options: {
      readonly data: BunSocketData;
      readonly headers: Readonly<Record<string, string>>;
    },
  ) => boolean;
  stop: (closeActiveConnections?: boolean) => Promise<void>;
}

export interface BunServeOptions {
  readonly port: number;
  readonly hostname?: string;
  readonly reusePort: boolean;
  readonly development: boolean;
  readonly idleTimeout: number;
  readonly maxRequestBodySize: number;
  readonly tls?: {
    readonly cert: string;
    readonly key: string;
    readonly passphrase?: string;
  };
  readonly fetch: (
    request: Request,
    server: BunServer,
  ) => Response | undefined | Promise<Response | undefined>;
  readonly websocket: {
    readonly maxPayloadLength: number;
    readonly backpressureLimit: number;
    readonly idleTimeout: number;
    readonly sendPings: boolean;
    readonly open: (socket: BunWebSocket) => void;
    readonly message: (
      socket: BunWebSocket,
      message: string | Uint8Array,
    ) => void;
    readonly close: (
      socket: BunWebSocket,
      code: number,
      reason: string,
    ) => void;
  };
}

interface BunRuntime {
  readonly serve: (options: BunServeOptions) => BunServer;
}

export function bunRuntime(): BunRuntime {
  const scope: object = globalThis;
  if (!hasBun(scope)) {
    throw new Error('The bun transport only works on Bun.');
  }
  return scope.Bun;
}

function hasBun(scope: object): scope is { readonly Bun: BunRuntime } {
  return 'Bun' in scope;
}
