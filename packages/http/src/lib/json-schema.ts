import type { StandardSchemaV1 } from '@tessellation/core';

import type { JsonSchema } from './serializer.js';

interface JsonSchemaConverter {
  input?: (options: { target: string }) => unknown;
  output?: (options: { target: string }) => unknown;
}

/**
 * The JSON Schema of a Standard Schema, via the Standard JSON Schema
 * extension (`~standard.jsonSchema`, implemented by Zod 4, Valibot, ArkType).
 * `input` describes what clients send (fields with defaults are optional);
 * `output` describes what the schema produces. Undefined when the library
 * does not support it or the schema cannot be expressed (e.g. transforms).
 */
export function jsonSchemaOf(
  schema: StandardSchemaV1,
  io: 'input' | 'output',
): Exclude<JsonSchema, boolean> | undefined {
  const converter = (
    schema['~standard'] as { jsonSchema?: JsonSchemaConverter }
  ).jsonSchema;
  const convert = converter?.[io];
  if (typeof convert !== 'function') {
    return undefined;
  }
  try {
    const result = convert.call(converter, { target: 'draft-2020-12' });
    return typeof result === 'object' && result !== null
      ? (result as Exclude<JsonSchema, boolean>)
      : undefined;
  } catch {
    return undefined;
  }
}
