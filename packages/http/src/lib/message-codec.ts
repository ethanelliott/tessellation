import type { StandardSchemaV1 } from '@tessellation/core';

import { jsonSchemaOf } from './json-schema.js';
import { compileSerializer, type Serializer } from './serializer.js';
import { invalidMessageDetail } from './validation.js';

type Schema = StandardSchemaV1;

export type Decoded =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly problem: string };

/** How a WebSocket route with schemas reads and writes its messages. */
export interface MessageCodec {
  readonly encode: Serializer | undefined;
  readonly decode:
    ((message: string | Uint8Array) => Decoded | Promise<Decoded>) | undefined;
}

export function messageCodec(
  receives: Schema | undefined,
  sends: Schema | undefined,
): MessageCodec {
  return {
    encode: sends === undefined ? undefined : serializerOf(sends),
    decode:
      receives === undefined
        ? undefined
        : (message) => decode(receives, message),
  };
}

export function serializerOf(schema: Schema): Serializer {
  const json = jsonSchemaOf(schema, 'output');
  return json === undefined
    ? (value) => JSON.stringify(value)
    : compileSerializer(json);
}

function decode(
  schema: Schema,
  message: string | Uint8Array,
): Decoded | Promise<Decoded> {
  let value: unknown;
  try {
    value = JSON.parse(
      typeof message === 'string' ? message : new TextDecoder().decode(message),
    );
    // eslint-disable-next-line tessellation/require-error-cause -- the client is told that its message is not JSON.
  } catch {
    return { ok: false, problem: 'The message is not JSON.' };
  }
  const result = schema['~standard'].validate(value);
  return result instanceof Promise ? result.then(settled) : settled(result);
}

function settled(
  result: Awaited<ReturnType<Schema['~standard']['validate']>>,
): Decoded {
  return result.issues === undefined
    ? { ok: true, value: result.value }
    : { ok: false, problem: invalidMessageDetail(result.issues) };
}
