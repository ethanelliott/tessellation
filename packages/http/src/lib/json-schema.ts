import type { StandardSchemaV1 } from '@tessellation/core';

import { isJsonObject } from './json.js';
import { isJsonSchemaObject, type JsonSchema } from './serializer.js';

interface ZodOverride {
  readonly zodSchema: {
    readonly _zod: { readonly def: { readonly type: string } };
  };
  readonly jsonSchema: object;
}

export function jsonSchemaOf(
  schema: StandardSchemaV1,
  io: 'input' | 'output',
): Exclude<JsonSchema, boolean> | undefined {
  const converter: unknown = Reflect.get(schema['~standard'], 'jsonSchema');
  const convert = isJsonObject(converter) ? converter[io] : undefined;
  if (typeof convert !== 'function') {
    return undefined;
  }
  try {
    const result: unknown = Reflect.apply(convert, converter, [
      { target: 'draft-2020-12', ...librarySettings(schema) },
    ]);
    return isJsonSchemaObject(result) ? result : undefined;
    // eslint-disable-next-line tessellation/require-error-cause -- a schema with no JSON Schema form, such as a transform, is documented without one.
  } catch {
    return undefined;
  }
}

function librarySettings(schema: StandardSchemaV1): object {
  return schema['~standard'].vendor === 'zod'
    ? { libraryOptions: { unrepresentable: 'any', override: describeDates } }
    : {};
}

function describeDates({ zodSchema, jsonSchema }: ZodOverride): void {
  if (zodSchema._zod.def.type === 'date') {
    Object.assign(jsonSchema, { type: 'string', format: 'date-time' });
  }
}
