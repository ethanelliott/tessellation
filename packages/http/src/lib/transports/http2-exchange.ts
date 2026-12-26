import { constants, type ServerHttp2Stream } from 'node:http2';

import type {
  OutgoingResponse,
  ResponseSink,
  ResponseStream,
} from '../request.js';
import type { Http2Connections } from './http2-connections.js';
import type { NodeRequest } from './node-request.js';

const { NGHTTP2_CANCEL, NGHTTP2_NO_ERROR } = constants;

const CONNECTION_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
]);

const PART = 64 * 1024;

type StreamHeaders = Record<string, number | string | string[]>;

interface Sending {
  readonly timeout: number;
  readonly connections: Http2Connections;
}

export class Http2Sink implements ResponseSink {
  constructor(
    private readonly request: NodeRequest,
    private readonly raw: ServerHttp2Stream,
    private readonly sending: Sending,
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
      this.sendBody(body);
    }
  }

  private sendBody(body: string | Uint8Array): void {
    if (body.length <= PART) {
      this.end(body);
    } else {
      void this.writeParts(bytesOf(body)).then(() => this.end());
    }
  }

  private write(chunk: Uint8Array): Promise<void> | undefined {
    return chunk.byteLength <= PART
      ? this.writePart(chunk)
      : this.writeParts(chunk);
  }

  private async writeParts(chunk: Uint8Array): Promise<void> {
    for (let start = 0; start < chunk.byteLength; start += PART) {
      await this.writePart(chunk.subarray(start, start + PART));
    }
  }

  private writePart(part: Uint8Array): Promise<void> | undefined {
    const { raw: stream } = this;
    if (stream.destroyed || stream.write(part)) {
      return undefined;
    }
    return new Promise((resolve) => {
      this.whileSending('drain', resolve);
    });
  }

  private end(part?: string | Uint8Array): void {
    if (!this.raw.destroyed) {
      this.raw.end(part);
      this.whileSending('finish');
    }
  }

  private whileSending(sent: 'drain' | 'finish', then?: () => void): void {
    const { raw: stream, sending } = this;
    const timer =
      sending.timeout > 0
        ? setTimeout(() => this.cancel(), sending.timeout)
        : undefined;
    const done = (): void => {
      clearTimeout(timer);
      stream.off(sent, done);
      stream.off('close', done);
      then?.();
    };
    stream.on(sent, done);
    stream.on('close', done);
  }

  stream(
    status: number,
    headers: Readonly<Record<string, string>>,
    cookies: readonly string[] = [],
  ): ResponseStream {
    const { raw: stream } = this;
    this.respond(streamHeaders(status, headers, cookies), false);
    return {
      write: (chunk) => this.write(bytesOf(chunk)),
      end: () => this.end(),
      destroy() {
        stream.close(NGHTTP2_CANCEL);
      },
    };
  }

  private cancel(): void {
    const { raw: stream, sending } = this;
    const { session } = stream;
    stream.close(NGHTTP2_CANCEL);
    if (session !== undefined) {
      sending.connections.closeUnlessAnswered(session, sending.timeout);
    }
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

function bytesOf(body: string | Uint8Array): Uint8Array {
  return typeof body === 'string' ? Buffer.from(body) : body;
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
