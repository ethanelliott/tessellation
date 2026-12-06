import type { StandardSchemaV1 } from '@tessellation/core';

import type { JsonSchema } from './serializer.js';

interface JsonSchemaConverter {
  input?: (options: { target: string }) => unknown;
  output?: (options: { target: string }) => unknown;
}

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
    // eslint-disable-next-line tessellation/require-error-cause -- a schema with no JSON Schema form, such as a transform, is documented without one.
  } catch {
    return undefined;
  }
}
