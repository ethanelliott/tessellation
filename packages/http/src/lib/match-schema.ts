import { isJsonObject } from './json.js';
import { hasToJson } from './projections.js';
import type { JsonSchema } from './serializer.js';

export type Matcher = (value: unknown) => boolean;

type Definitions = Readonly<Record<string, unknown>>;
type SchemaObject = Exclude<JsonSchema, boolean>;

const LOCAL_REF = /^#\/\$defs\/(.+)$/;

const TYPES: Readonly<Record<string, Matcher>> = {
  null: (value) => value === null,
  boolean: (value) => typeof value === 'boolean',
  string: (value) => typeof value === 'string',
  number: (value) => typeof value === 'number',
  integer: (value) => typeof value === 'number',
  array: Array.isArray,
  object: isJsonObject,
};

export function compileMatcher(
  schema: JsonSchema,
  definitions: Definitions,
): Matcher {
  return new MatcherCompiler(definitions).compile(schema);
}

class MatcherCompiler {
  private readonly references = new Map<string, Matcher>();

  constructor(private readonly definitions: Definitions) {}

  compile(schema: JsonSchema): Matcher {
    if (typeof schema === 'boolean') {
      return () => schema;
    }
    if (typeof schema['$ref'] === 'string') {
      return this.reference(schema['$ref']);
    }
    const tests = [
      ...valueTests(schema),
      ...this.composedTests(schema),
      ...this.propertyTests(schema),
      ...this.itemTests(schema),
    ];
    return (value) => hasToJson(value) || tests.every((test) => test(value));
  }

  private reference(ref: string): Matcher {
    const known = this.references.get(ref);
    if (known !== undefined) {
      return known;
    }
    let matcher: Matcher = () => true;
    this.references.set(ref, (value) => matcher(value));
    const definition = this.definitions[LOCAL_REF.exec(ref)?.[1] ?? ''];
    if (isJsonObject(definition)) {
      matcher = this.compile(definition);
    }
    return matcher;
  }

  private composedTests(schema: SchemaObject): Matcher[] {
    const all = (schema.allOf ?? []).map((member) => this.compile(member));
    const options = schema.anyOf ?? schema.oneOf;
    if (options === undefined) {
      return all;
    }
    const some = options.map((option) => this.compile(option));
    return [...all, (value) => some.some((test) => test(value))];
  }

  private propertyTests(schema: SchemaObject): Matcher[] {
    const required = schema.required ?? [];
    const properties = Object.entries(schema.properties ?? {}).map(
      ([key, property]) => [key, this.compile(property)] as const,
    );
    if (required.length === 0 && properties.length === 0) {
      return [];
    }
    return [
      (value) =>
        !isJsonObject(value) ||
        (required.every((key) => value[key] !== undefined) &&
          properties.every(
            ([key, test]) => value[key] === undefined || test(value[key]),
          )),
    ];
  }

  private itemTests({ items, prefixItems = [] }: SchemaObject): Matcher[] {
    if (items === undefined && prefixItems.length === 0) {
      return [];
    }
    const first = prefixItems.map((item) => this.compile(item));
    const rest = this.compile(items ?? true);
    return [
      (value) =>
        !Array.isArray(value) ||
        value.every((item, index) => (first[index] ?? rest)(item)),
    ];
  }
}

function valueTests(schema: SchemaObject): Matcher[] {
  const tests: Matcher[] = [];
  if (schema.type !== undefined) {
    const types = [schema.type].flat().map((type) => TYPES[type]);
    tests.push((value) => types.some((test) => test(value)));
  }
  if ('const' in schema) {
    tests.push((value) => value === schema['const']);
  }
  if (schema.enum !== undefined) {
    const allowed = new Set(schema.enum);
    tests.push((value) => allowed.has(value));
  }
  return tests;
}
