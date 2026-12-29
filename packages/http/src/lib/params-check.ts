import type { StandardSchemaV1 } from '@tessellation/core';

import { inputSchemaOf } from './json-schema.js';

interface ParamsPlace {
  readonly path: string;
  readonly ownPath: string;
  readonly ownNames: readonly string[];
  readonly groupNames: readonly string[];
}

export function checkParams(
  schema: StandardSchemaV1,
  { path, ownPath, ownNames, groupNames }: ParamsPlace,
): void {
  if (ownNames.length === 0) {
    throw new Error(
      `"${path}" declares a params schema but its own path "${ownPath}" has no parameters.`,
    );
  }
  for (const name of namesWithOwnValue(schema)) {
    if (ownNames.includes(name)) {
      continue;
    }
    throw new Error(
      groupNames.includes(name)
        ? `"${path}" declares the parameter "${name}", which belongs to the group it is in. Leave it out here: handlers get it from the group, and a schema for it goes there.`
        : `"${path}" declares the parameter "${name}", which its own path "${ownPath}" does not have.`,
    );
  }
}

function namesWithOwnValue(schema: StandardSchemaV1): string[] {
  const { properties = {}, required = [] } = inputSchemaOf(schema) ?? {};
  return Object.entries(properties)
    .filter(
      ([name, property]) =>
        required.includes(name) ||
        (typeof property === 'object' && 'default' in property),
    )
    .map(([name]) => name);
}
