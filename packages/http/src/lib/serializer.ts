import { isJsonObject } from './json.js';

export type JsonSchema =
  | boolean
  | {
      type?: string | string[];
      properties?: Record<string, JsonSchema>;
      additionalProperties?: JsonSchema;
      patternProperties?: Record<string, JsonSchema>;
      items?: JsonSchema;
      prefixItems?: JsonSchema[];
      anyOf?: JsonSchema[];
      oneOf?: JsonSchema[];
      [key: string]: unknown;
    };

/** Whether `value` is a JSON Schema object. Checks the shape, not each keyword. */
export function isJsonSchemaObject(
  value: unknown,
): value is Exclude<JsonSchema, boolean> {
  return isJsonObject(value);
}

export type Serializer = (value: unknown) => string;
type Projection = (value: unknown) => unknown;

const LOCAL_REF = /^#\/\$defs\/(.+)$/;

class Compiler {
  private readonly functions: string[] = [];
  private readonly definitions = new Map<string, string | undefined>();

  constructor(private readonly defs: Readonly<Record<string, unknown>>) {}

  compile(schema: JsonSchema): string | undefined {
    if (typeof schema !== 'object') {
      return undefined;
    }
    if (typeof schema['$ref'] === 'string') {
      return this.reference(schema['$ref']);
    }
    const nullable = nullableInner(schema);
    if (nullable !== undefined) {
      return this.nullable(nullable);
    }
    if (
      schema.type === 'array' &&
      schema.items !== undefined &&
      schema.prefixItems === undefined
    ) {
      return this.array(schema.items);
    }
    if (
      schema.type === 'object' &&
      schema.properties !== undefined &&
      !keepsExtraProperties(schema)
    ) {
      return this.object(schema.properties);
    }
    return undefined;
  }

  private nullable(schema: JsonSchema): string | undefined {
    const inner = this.compile(schema);
    return inner === undefined
      ? undefined
      : this.define(
          (name) =>
            `function ${name}(v) { return v === null ? null : ${inner}(v); }`,
        );
  }

  private array(items: JsonSchema): string | undefined {
    const item = this.compile(items);
    return item === undefined
      ? undefined
      : this.define(
          (name) =>
            `function ${name}(v) {\n` +
            `  if (!Array.isArray(v)) return v;\n` +
            `  const n = v.length, out = new Array(n);\n` +
            `  for (let i = 0; i < n; i++) out[i] = ${item}(v[i]);\n` +
            `  return out;\n}`,
        );
  }

  private object(properties: Readonly<Record<string, JsonSchema>>): string {
    const entries = Object.entries(properties).map(([key, property]) => {
      const access = `v[${JSON.stringify(key)}]`;
      const fn = this.compile(property);
      const literalKey =
        key === '__proto__' ? `[${JSON.stringify(key)}]` : JSON.stringify(key);
      return `${literalKey}: ${fn === undefined ? access : `${fn}(${access})`}`;
    });
    return this.define(
      (name) =>
        `function ${name}(v) {\n` +
        `  if (typeof v !== 'object' || v === null || Array.isArray(v) || typeof v.toJSON === 'function') return v;\n` +
        `  return { ${entries.join(', ')} };\n}`,
    );
  }

  private reference(ref: string): string | undefined {
    const name = LOCAL_REF.exec(ref)?.[1];
    const definition = name === undefined ? undefined : this.defs[name];
    if (
      name === undefined ||
      (typeof definition !== 'boolean' && !isJsonSchemaObject(definition))
    ) {
      return undefined;
    }
    if (this.definitions.has(name)) {
      return this.definitions.get(name);
    }

    const fn = `d${this.definitions.size}`;
    this.definitions.set(name, fn);
    const body = this.compile(definition);
    if (body === undefined) {
      this.definitions.set(name, undefined);
      this.functions.push(`function ${fn}(v) { return v; }`);
      return undefined;
    }
    this.functions.push(`function ${fn}(v) { return ${body}(v); }`);
    return fn;
  }

  source(entry: string): string {
    return `${this.functions.join('\n')}\nreturn ${entry};`;
  }

  private define(build: (name: string) => string): string {
    const name = `p${this.functions.length}`;
    this.functions.push(build(name));
    return name;
  }
}

function keepsExtraProperties(schema: Exclude<JsonSchema, boolean>): boolean {
  return (
    (schema.additionalProperties !== undefined &&
      schema.additionalProperties !== false) ||
    schema.patternProperties !== undefined
  );
}

function nullableInner(
  schema: Exclude<JsonSchema, boolean>,
): JsonSchema | undefined {
  const options = schema.anyOf ?? schema.oneOf;
  if (options?.length === 2 && Object.keys(schema).length === 1) {
    const nonNull = options.filter(
      (option) => !(typeof option === 'object' && option.type === 'null'),
    );
    if (nonNull.length === 1) {
      return nonNull[0];
    }
  }
  if (
    Array.isArray(schema.type) &&
    schema.type.length === 2 &&
    schema.type.includes('null')
  ) {
    return { ...schema, type: schema.type.find((type) => type !== 'null') };
  }
  return undefined;
}

export function compileProjection(schema: JsonSchema): Projection | undefined {
  const defs =
    typeof schema === 'object' && isJsonObject(schema['$defs'])
      ? schema['$defs']
      : {};
  const compiler = new Compiler(defs);
  const entry = compiler.compile(schema);
  if (entry === undefined) {
    return undefined;
  }
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-type-assertion -- compiles the generated serializer, built only from the route's schema.
  return new Function(compiler.source(entry))() as Projection;
}

export function compileSerializer(schema: JsonSchema): Serializer {
  const project = compileProjection(schema);
  return project === undefined
    ? (value) => JSON.stringify(value)
    : (value) => JSON.stringify(project(value));
}
