import { constants, type ServerHttp2Stream } from 'node:http2';

import type {
  OutgoingResponse,
  ResponseSink,
  ResponseStream,
} from '../request.js';
import type { NodeRequest } from './node-request.js';

const { NGHTTP2_CANCEL, NGHTTP2_NO_ERROR } = constants;

const CONNECTION_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
]);

type StreamHeaders = Record<string, number | string | string[]>;

export class Http2Sink implements ResponseSink {
  constructor(
    private readonly request: NodeRequest,
    private readonly raw: ServerHttp2Stream,
  ) {}

  get aborted(): boolean {
    return this.raw.aborted || (this.raw.destroyed && !this.finished);
  }

  private get finished(): boolean {
    return this.raw.writableEnded;
  }

  onAbort(handler: () => void): void {
    const { raw: stream } = this;
    stream.once('close', () => {
      if (this.aborted) {
        handler();
      }
    });
  }

  send({ status, headers, body, head, cookies }: OutgoingResponse): void {
    const outgoing = streamHeaders(status, headers, cookies);
    if (body !== undefined) {
      outgoing['content-length'] = String(
        typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength,
      );
    }
    if (body === undefined || head) {
      this.respond(outgoing, true);
    } else if (this.respond(outgoing, false)) {
      this.raw.end(body);
    }
  }

  stream(
    status: number,
    headers: Readonly<Record<string, string>>,
    cookies: readonly string[] = [],
  ): ResponseStream {
    const { raw: stream } = this;
    this.respond(streamHeaders(status, headers, cookies), false);
    return {
      write(chunk) {
        if (stream.destroyed || stream.write(chunk)) {
          return undefined;
        }
        return new Promise((resolve) => {
          const done = (): void => {
            stream.off('drain', done);
            stream.off('close', done);
            resolve();
          };
          stream.on('drain', done);
          stream.on('close', done);
        });
      },
      end() {
        if (!stream.destroyed) {
          stream.end();
        }
      },
      destroy() {
        stream.close(NGHTTP2_CANCEL);
      },
    };
  }

  private respond(headers: StreamHeaders, endStream: boolean): boolean {
    const { raw: stream, request } = this;
    if (stream.destroyed || stream.closed) {
      return false;
    }
    if (request.closeConnection) {
      stream.once('finish', () => {
        setImmediate(() => stream.close(NGHTTP2_NO_ERROR));
      });
    }
    stream.respond(headers, { endStream });
    return true;
  }
}

function streamHeaders(
  status: number,
  headers: Readonly<Record<string, string>>,
  cookies: readonly string[] = [],
): StreamHeaders {
  const outgoing: StreamHeaders = { ':status': status };
  for (const [name, value] of Object.entries(headers)) {
    if (!CONNECTION_HEADERS.has(name)) {
      outgoing[name] = value;
    }
  }
  if (cookies.length > 0) {
    const own = headers['set-cookie'] as string | undefined;
    outgoing['set-cookie'] =
      own === undefined ? [...cookies] : [own, ...cookies];
  }
  return outgoing;
}

export function limitReceiving(stream: ServerHttp2Stream, ms: number): void {
  if (ms === 0 || stream.endAfterHeaders) {
    return;
  }
  const timer = setTimeout(() => stream.close(NGHTTP2_CANCEL), ms);
  const done = (): void => clearTimeout(timer);
  stream.once('end', done);
  stream.once('close', done);
}
