import { explainNotJson, isNotJson } from '@tessellation/core/integration';

import { Reply } from './reply.js';

export interface PlainReplies {
  readonly declared: readonly number[];
  readonly status: number | undefined;
}

export function plainReplies(
  responses: ReadonlyMap<number, unknown>,
): PlainReplies {
  const declared = [...responses.keys()].filter(
    (status) => status >= 200 && status < 300,
  );
  return { declared, status: plainStatus(declared) };
}

function plainStatus(declared: readonly number[]): number | undefined {
  if (declared.length === 0 || declared.includes(200)) {
    return 200;
  }
  return declared.length === 1 ? declared[0] : undefined;
}

interface Answering {
  readonly method: string;
  readonly path: string;
  readonly plain: PlainReplies;
}

function isReply(value: unknown): value is Reply {
  return value instanceof Reply;
}

export function toReply(value: unknown, route: Answering): Reply {
  if (isReply(value)) {
    return value;
  }
  const { declared, status } = route.plain;
  if (value === undefined) {
    if (declared.length > 0) {
      throw new TypeError(
        `${route.method} ${route.path} declares a ${declared.join(' or ')} response, but its handler returned undefined. Throw notFound() when there is nothing to send, or return noContent().`,
      );
    }
    return new Reply(204, undefined);
  }
  if (status === undefined) {
    throw new TypeError(
      `${route.method} ${route.path} declares the responses ${declared.join(' and ')}, so its handler has to say which it sends: return reply(${declared[0]}, body).`,
    );
  }
  if (isNotJson(value) && !(value instanceof Uint8Array)) {
    throw new TypeError(
      `${route.method} ${route.path} returned ${explainNotJson(value)}.`,
    );
  }
  return new Reply(status, value);
}
