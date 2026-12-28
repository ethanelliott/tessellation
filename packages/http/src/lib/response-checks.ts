import { findNotJson } from '@tessellation/core/integration';

import type { CompiledRoute } from './compile.js';
import { describeValue } from './describe.js';
import { FileBody } from './files/file.js';
import { Html } from './html.js';
import { jsonSchemaOf } from './json-schema.js';
import { isJsonObject } from './json.js';
import { compileMatcher } from './match-schema.js';
import { hasToJson } from './projections.js';
import type { Reply } from './reply.js';
import type { JsonSchema } from './serializer.js';
import { StreamBody } from './streaming.js';

type Check = (body: unknown) => string | undefined;

type SchemaObject = Exclude<JsonSchema, boolean>;

const LOCAL_REF = /^#\/\$defs\/(.+)$/;

export class ResponseChecks {
  private readonly checks = new WeakMap<object, Check>();

  verify(reply: Reply, route: CompiledRoute): Reply {
    const { body, status } = reply;
    if (isRaw(body)) {
      return reply;
    }
    const schema = route.responses.get(status);
    if (schema === undefined) {
      const lost = findNotJson(body, 'body');
      if (lost !== undefined) {
        throw new TypeError(
          `${route.method} ${route.path} returned a body that can't be sent: ${lost}.`,
        );
      }
      return reply;
    }
    let check = this.checks.get(schema);
    if (check === undefined) {
      check = compileCheck(jsonSchemaOf(schema, 'output') ?? true);
      this.checks.set(schema, check);
    }
    const problem = check(body);
    if (problem !== undefined) {
      throw new TypeError(
        `${route.method} ${route.path} returned a body that its ${status} response doesn't describe: ${problem}.`,
      );
    }
    return reply;
  }
}

function isRaw(body: unknown): boolean {
  return (
    body === undefined ||
    body instanceof StreamBody ||
    body instanceof FileBody ||
    body instanceof Html ||
    body instanceof Uint8Array
  );
}

function compileCheck(schema: JsonSchema): Check {
  const definitions =
    typeof schema === 'object' && isJsonObject(schema['$defs'])
      ? schema['$defs']
      : {};
  const matches = compileMatcher(schema, definitions);
  return (body) =>
    matches(body) ? undefined : new Mismatch(definitions).of(body, schema, '');
}

class Mismatch {
  constructor(
    private readonly definitions: Readonly<Record<string, unknown>>,
  ) {}

  of(value: unknown, given: JsonSchema, path: string): string {
    const schema = this.resolved(given);
    return (
      this.inObject(value, schema, path) ??
      this.inArray(value, schema, path) ??
      `${path === '' ? 'it' : path} is ${shown(value)}, not ${expected(schema)}`
    );
  }

  private resolved(schema: JsonSchema): SchemaObject {
    if (typeof schema === 'boolean') {
      return {};
    }
    const ref = schema['$ref'];
    const target =
      typeof ref === 'string'
        ? this.definitions[LOCAL_REF.exec(ref)?.[1] ?? '']
        : undefined;
    return isJsonObject(target) ? this.resolved(target) : schema;
  }

  private inObject(
    value: unknown,
    { properties, required = [] }: SchemaObject,
    path: string,
  ): string | undefined {
    if (properties === undefined || !isJsonObject(value) || hasToJson(value)) {
      return undefined;
    }
    const missing = required.find((key) => value[key] === undefined);
    if (missing !== undefined) {
      return `${at(path, missing)} is missing`;
    }
    const wrong = Object.entries(properties).find(
      ([key, schema]) =>
        value[key] !== undefined && !this.matches(value[key], schema),
    );
    return wrong && this.of(value[wrong[0]], wrong[1], at(path, wrong[0]));
  }

  private inArray(
    value: unknown,
    { items }: SchemaObject,
    path: string,
  ): string | undefined {
    if (items === undefined || !Array.isArray(value)) {
      return undefined;
    }
    const index = value.findIndex((item) => !this.matches(item, items));
    return index === -1
      ? undefined
      : this.of(value[index], items, `${path}[${index}]`);
  }

  private matches(value: unknown, schema: JsonSchema): boolean {
    return compileMatcher(schema, this.definitions)(value);
  }
}

function at(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`;
}

function shown(value: unknown): string {
  return Array.isArray(value) ? 'a list' : describeValue(value);
}

function expected({ type, enum: values, ...schema }: SchemaObject): string {
  if ('const' in schema) {
    return JSON.stringify(schema['const']);
  }
  if (values !== undefined) {
    return `one of ${values.map((value) => JSON.stringify(value)).join(', ')}`;
  }
  return type === undefined
    ? 'any of the shapes it may have'
    : `of type ${[type].flat().join(' or ')}`;
}
