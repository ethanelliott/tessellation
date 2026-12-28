import type { CompiledRoute } from './compile.js';
import { describeValue } from './describe.js';
import type { HttpError } from './errors.js';
import { isFileBody } from './files/file-sender.js';
import { Html } from './html.js';
import type { Reply } from './reply.js';
import { StreamBody } from './streaming.js';

export interface Outgoing {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Record<string, string>;
  readonly cookies: readonly string[];
  readonly error: HttpError | undefined;
}

export function outgoing(reply: Reply): Outgoing {
  return {
    status: reply.status,
    body: reply.body,
    headers: { ...reply.headers },
    cookies: reply.cookies,
    error: reply.error,
  };
}

export function isSentInParts(body: unknown): boolean {
  return body instanceof StreamBody || isFileBody(body);
}

export function encodeReply(
  reply: Reply,
  route: CompiledRoute | undefined,
):
  | {
      readonly headers: Readonly<Record<string, string>>;
      readonly payload: string | Uint8Array | undefined;
    }
  | undefined {
  if (isSentInParts(reply.body)) {
    return undefined;
  }
  const response = outgoing(reply);
  return {
    headers: response.headers,
    payload: serializePayload(response, route),
  };
}

export function serializePayload(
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
