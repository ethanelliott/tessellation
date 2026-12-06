import type { HttpEngine } from './engine.js';
import { HttpRequest, type ResponseSink } from './request.js';

export interface TestRequestInit {
  method?: string;
  /** Path, optionally with a query string: `/users?page=2`. */
  path: string;
  headers?: Record<string, string>;
  /** A string or bytes are sent as-is; anything else as JSON (with content-type set). */
  body?: unknown;
  remoteAddress?: string;
}

export interface TestResponse {
  status: number;
  /** Lower-case header names. */
  headers: Record<string, string>;
  /** `Set-Cookie` values, one per cookie (including one set as a header). */
  cookies: string[];
  body: Buffer;
  /** True when a streamed body failed part-way and the connection was closed. */
  incomplete: boolean;
  text: () => string;
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body type, as with a typed fetch.
  json: <T = unknown>() => T;
}

class TestRequest extends HttpRequest {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly headers: Record<string, string | undefined>;
  readonly remoteAddress: string;
  private readonly bytes: Uint8Array;

  constructor(init: TestRequestInit) {
    super();
    const queryStart = init.path.indexOf('?');
    this.method = (init.method ?? 'GET').toUpperCase();
    this.path = queryStart === -1 ? init.path : init.path.slice(0, queryStart);
    this.query = queryStart === -1 ? '' : init.path.slice(queryStart + 1);
    this.remoteAddress = init.remoteAddress ?? '127.0.0.1';
    this.headers = {};
    for (const [name, value] of Object.entries(init.headers ?? {})) {
      this.headers[name.toLowerCase()] = value;
    }

    const { body } = init;
    if (body === undefined) {
      this.bytes = new Uint8Array(0);
    } else if (typeof body === 'string') {
      this.bytes = Buffer.from(body);
    } else if (body instanceof Uint8Array) {
      this.bytes = body;
    } else {
      this.bytes = Buffer.from(JSON.stringify(body));
      this.headers['content-type'] ??= 'application/json';
    }
  }

  body(): Promise<Uint8Array> {
    return Promise.resolve(this.bytes);
  }
}

export function dispatch(
  engine: HttpEngine,
  init: TestRequestInit,
): Promise<TestResponse> {
  return new Promise((resolve) => {
    engine.handle(new TestRequest(init), testSink(resolve));
  });
}

interface Received {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bytes: Buffer;
  readonly cookies: readonly string[];
  readonly incomplete: boolean;
}

/** A sink that collects the whole response, streamed or not. */
function testSink(resolve: (response: TestResponse) => void): ResponseSink {
  const finish = (received: Received): void => {
    resolve(testResponse(received));
  };
  return {
    aborted: false,
    onAbort: () => undefined,
    send({ status, headers, body, head, cookies = [] }) {
      const bytes = toBuffer(head ? undefined : body);
      finish({ status, headers, bytes, cookies, incomplete: false });
    },
    stream(status, headers, cookies = []) {
      const chunks: Buffer[] = [];
      const end = (incomplete: boolean): void => {
        const bytes = Buffer.concat(chunks);
        finish({ status, headers, bytes, cookies, incomplete });
      };
      return {
        write(chunk) {
          chunks.push(Buffer.from(chunk));
          return undefined;
        },
        end: () => {
          end(false);
        },
        destroy: () => {
          end(true);
        },
      };
    },
  };
}

function testResponse({
  status,
  headers,
  bytes,
  cookies,
  incomplete,
}: Received): TestResponse {
  const setCookie = headers['set-cookie'] as string | undefined;
  return {
    status,
    headers: { ...headers },
    cookies: [...(setCookie === undefined ? [] : [setCookie]), ...cookies],
    body: bytes,
    incomplete,
    text: () => bytes.toString('utf8'),
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters, @typescript-eslint/no-unsafe-type-assertion -- the caller names the body type.
    json: <T>() => JSON.parse(bytes.toString('utf8')) as T,
  };
}

function toBuffer(body: string | Uint8Array | undefined): Buffer {
  if (body === undefined) {
    return Buffer.alloc(0);
  }
  return typeof body === 'string'
    ? Buffer.from(body)
    : Buffer.from(body.buffer, body.byteOffset, body.byteLength);
}
