import { open } from 'node:fs/promises';

import { type Logger, runInInjectionContext } from '@tessellation/core';

import type { CompiledRoute } from './compile.js';
import type { Compressor } from './compression.js';
import { describeValue } from './describe.js';
import type { HttpError } from './errors.js';
import { etagMatches, weakEtag } from './etag.js';
import { FileBody } from './files/file.js';
import { planFile, readFile } from './files/send-file.js';
import { Html } from './html.js';
import type { Reply } from './reply.js';
import type { Delivery } from './request-scope.js';
import type { HttpRequest, ResponseSink, ResponseStream } from './request.js';
import { StreamBody, type StreamChunk } from './streaming.js';

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const INVALID_HEADER_VALUE = /[^\t\x20-\x7e\x80-\xff]/;

export interface WriterOptions {
  readonly logger: Logger;
  readonly securityHeaders: readonly (readonly [string, string])[];
  readonly compressor: Compressor | undefined;
  readonly etag: boolean;
}

interface Outgoing {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Record<string, string>;
  readonly cookies: readonly string[];
  readonly error: HttpError | undefined;
}

interface ActiveStream {
  readonly body: StreamBody;
  readonly controller: AbortController;
  destroy: boolean;
}

export class ResponseWriter {
  closing = false;
  private readonly logger: Logger;
  private readonly securityNames: readonly string[];
  private readonly securityValues: readonly string[];
  private readonly compressor: Compressor | undefined;
  private readonly etag: boolean;
  private readonly streams = new Set<ActiveStream>();

  constructor(options: WriterOptions) {
    checkHeaders(Object.fromEntries(options.securityHeaders));
    this.logger = options.logger;
    this.securityNames = options.securityHeaders.map(([name]) => name);
    this.securityValues = options.securityHeaders.map(([, value]) => value);
    this.compressor = options.compressor;
    this.etag = options.etag;
  }

  get streamCount(): number {
    return this.streams.size;
  }

  abortStreams(reason: unknown): void {
    for (const stream of this.streams) {
      stream.destroy = !stream.body.endOnShutdown;
      stream.controller.abort(reason);
    }
  }

  endStreams(reason: unknown): void {
    for (const stream of this.streams) {
      if (stream.body.endOnShutdown) {
        stream.controller.abort(reason);
      }
    }
  }

  send(delivery: Delivery, reply: Reply): Promise<void> | undefined {
    if (delivery.sink.aborted) {
      return undefined;
    }
    checkHeaders(reply.headers);
    const response = outgoing(reply);
    const { headers, body } = response;
    if (body instanceof StreamBody) {
      return this.sendStream(delivery, response, body);
    }
    if (body instanceof FileBody) {
      return this.sendFile(delivery, response, body);
    }
    const payload = serializePayload(response, delivery.route);
    this.finishHeaders(headers);
    return this.sendPayload(delivery, response, payload);
  }

  private finishHeaders(headers: Record<string, string>): void {
    const names = this.securityNames;
    const values = this.securityValues;
    for (let index = 0; index < names.length; index += 1) {
      headers[names[index]] ??= values[index];
    }
    if (this.closing) {
      headers['connection'] = 'close';
    }
  }

  private sendPayload(
    { request, sink }: Delivery,
    response: Outgoing,
    payload: string | Uint8Array | undefined,
  ): Promise<void> | undefined {
    const { status, headers, cookies } = response;
    const head = request.method === 'HEAD';
    if (
      status === 200 &&
      payload !== undefined &&
      (head || request.method === 'GET') &&
      this.notModified(request, headers, payload)
    ) {
      delete headers['content-type'];
      sink.send({ status: 304, headers, body: undefined, head, cookies });
      return undefined;
    }
    if (
      this.compressor !== undefined &&
      payload !== undefined &&
      !head &&
      status !== 204 &&
      status !== 304
    ) {
      return this.compressor
        .apply(request.headers['accept-encoding'], headers, payload)
        .then((compressed) => {
          if (!sink.aborted) {
            sink.send({ status, headers, body: compressed, head, cookies });
          }
        });
    }
    sink.send({ status, headers, body: payload, head, cookies });
    return undefined;
  }

  private notModified(
    request: HttpRequest,
    headers: Record<string, string>,
    payload: string | Uint8Array,
  ): boolean {
    let tag = headers['etag'] as string | undefined;
    if (tag === undefined && this.etag) {
      tag = weakEtag(payload);
      headers['etag'] = tag;
    }
    return (
      tag !== undefined && etagMatches(request.headers['if-none-match'], tag)
    );
  }

  private sendStream(
    delivery: Delivery,
    response: Outgoing,
    body: StreamBody,
  ): Promise<void> | undefined {
    const { headers } = response;
    headers['content-type'] ??= 'application/octet-stream';
    this.finishHeaders(headers);
    delete headers['content-length'];
    if (delivery.request.method === 'HEAD') {
      delivery.sink.send({
        status: response.status,
        headers,
        body: undefined,
        head: true,
        cookies: response.cookies,
      });
      return undefined;
    }
    return this.pump(delivery, response, body);
  }

  private async sendFile(
    delivery: Delivery,
    response: Outgoing,
    body: FileBody,
  ): Promise<void> {
    const handle = await open(body.path, 'r');
    try {
      const plan = planFile(delivery.request, response, await handle.stat());
      const { headers } = plan;
      this.finishHeaders(headers);
      if (plan.status !== 304) {
        headers['content-length'] = String(plan.length);
      }
      if (!plan.withBody) {
        delivery.sink.send({
          status: plan.status,
          headers,
          body: undefined,
          head: true,
          cookies: response.cookies,
        });
        return;
      }
      const stream = new StreamBody((signal) => readFile(handle, plan, signal));
      await this.pump(
        delivery,
        { ...response, status: plan.status, body: stream, headers },
        stream,
      );
    } finally {
      await handle.close();
    }
  }

  private async pump(
    delivery: Delivery,
    response: Outgoing,
    body: StreamBody,
  ): Promise<void> {
    const { sink } = delivery;
    const active = this.track(sink, body);
    const { signal } = active.controller;
    const stopped = whenAborted(signal);
    const out =
      sink.stream?.(response.status, response.headers, response.cookies) ??
      collect(sink, response);
    let iterator: AsyncIterator<StreamChunk> | undefined;
    let failed = false;
    try {
      const source = runInInjectionContext(delivery.injector, () =>
        body.open(signal),
      );
      iterator = source[Symbol.asyncIterator]();
      await copy(iterator, out, stopped);
    } catch (error) {
      if (!signal.aborted) {
        failed = true;
        this.logger.error('The response stream failed; closed the connection', {
          method: delivery.request.method,
          route: delivery.route?.path,
          err: error,
        });
      }
    } finally {
      this.streams.delete(active);
      active.controller.abort(
        new DOMException('The response ended.', 'AbortError'),
      );
      delivery.scope?.abort(signal.reason);
      this.close(iterator);
      if (!sink.aborted) {
        endStream(out, failed || active.destroy);
      }
    }
  }

  private track(sink: ResponseSink, body: StreamBody): ActiveStream {
    const active: ActiveStream = {
      body,
      controller: new AbortController(),
      destroy: false,
    };
    this.streams.add(active);
    sink.onAbort(() =>
      active.controller.abort(
        new DOMException('The client disconnected.', 'AbortError'),
      ),
    );
    if (this.closing && body.endOnShutdown) {
      active.controller.abort(
        new DOMException('The server is shutting down.', 'AbortError'),
      );
    }
    return active;
  }

  private close(iterator: AsyncIterator<StreamChunk> | undefined): void {
    void Promise.resolve(iterator?.return?.()).catch((error: unknown) => {
      this.logger.warn('A response body failed to close', { err: error });
    });
  }
}

function outgoing(reply: Reply): Outgoing {
  return {
    status: reply.status,
    body: reply.body,
    headers: { ...reply.headers },
    cookies: reply.cookies,
    error: reply.error,
  };
}

function serializePayload(
  response: Outgoing,
  route: CompiledRoute | undefined,
): string | Uint8Array | undefined {
  const { headers, body, status } = response;
  if (body === undefined || (body === null && status === 204)) {
    return undefined;
  }
  if (typeof body === 'string') {
    headers['content-type'] ??= 'text/plain; charset=utf-8';
    return body;
  }
  if (body instanceof Html) {
    headers['content-type'] ??= 'text/html; charset=utf-8';
    return body.value;
  }
  if (body instanceof Uint8Array) {
    headers['content-type'] ??= 'application/octet-stream';
    return body;
  }
  const serialize =
    (response.error !== undefined
      ? undefined
      : route?.serializers.get(status)) ?? JSON.stringify;
  const payload: unknown = serialize(body);
  if (typeof payload !== 'string') {
    throw new TypeError(
      `The response body could not be serialized as JSON (it is ${describeValue(body)}).`,
    );
  }
  headers['content-type'] ??= 'application/json';
  return payload;
}

async function copy(
  iterator: AsyncIterator<StreamChunk>,
  out: ResponseStream,
  stopped: Promise<'stopped'>,
): Promise<void> {
  for (;;) {
    const next = await Promise.race([iterator.next(), stopped]);
    if (next === 'stopped' || next.done === true) {
      return;
    }
    const chunk: unknown = next.value;
    if (typeof chunk !== 'string' && !(chunk instanceof Uint8Array)) {
      throw new TypeError(
        `A response stream must produce strings or Uint8Arrays, but it produced ${describeValue(chunk)}.`,
      );
    }
    if (chunk.length === 0) {
      continue;
    }
    const wait = out.write(chunk);
    if (wait !== undefined) {
      await Promise.race([wait, stopped]);
    }
  }
}

function whenAborted(signal: AbortSignal): Promise<'stopped'> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve('stopped');
    } else {
      signal.addEventListener('abort', () => resolve('stopped'), {
        once: true,
      });
    }
  });
}

function endStream(out: ResponseStream, destroy: boolean): void {
  if (destroy) {
    out.destroy();
  } else {
    out.end();
  }
}

function collect(sink: ResponseSink, response: Outgoing): ResponseStream {
  const chunks: Buffer[] = [];
  return {
    write(chunk) {
      chunks.push(Buffer.from(chunk));
      return undefined;
    },
    end() {
      sink.send({
        status: response.status,
        headers: response.headers,
        body: Buffer.concat(chunks),
        head: false,
        cookies: response.cookies,
      });
    },
    destroy() {
      sink.send({
        status: 500,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          connection: 'close',
        },
        body: 'The response stream failed.',
        head: false,
      });
    },
  };
}

function checkHeaders(headers: Readonly<Record<string, string>>): void {
  for (const name in headers) {
    const value = headers[name];
    if (!HEADER_NAME.test(name)) {
      throw new TypeError(
        `Invalid response header name ${JSON.stringify(name)}.`,
      );
    }
    if (typeof value !== 'string' || INVALID_HEADER_VALUE.test(value)) {
      throw new TypeError(
        `Invalid value for the response header "${name}": ${JSON.stringify(value)}.`,
      );
    }
  }
}
