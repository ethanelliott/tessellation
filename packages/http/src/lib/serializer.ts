import { isJsonObject } from './json.js';
import { compileMatcher, type Matcher } from './match-schema.js';
import { type Projection, projections } from './projections.js';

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
      allOf?: JsonSchema[];
      required?: string[];
      enum?: unknown[];
      [key: string]: unknown;
    };

export function isJsonSchemaObject(
  value: unknown,
): value is Exclude<JsonSchema, boolean> {
  return isJsonObject(value);
}

export type Serializer = (value: unknown) => string;

const LOCAL_REF = /^#\/\$defs\/(.+)$/;

class Compiler {
  readonly unions: Matcher[][] = [];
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
    if (isComposed(schema)) {
      const options = schema.anyOf ?? schema.oneOf;
      return options === undefined
        ? this.intersection(schema.allOf ?? [])
        : this.union(options);
    }
    if (schema.type === 'array') {
      return schema.prefixItems === undefined
        ? this.array(schema.items)
        : this.tuple(schema.prefixItems, schema.items);
    }
    return schema.type === 'object' ? this.objectOrRecord(schema) : undefined;
  }

  private objectOrRecord(
    schema: Exclude<JsonSchema, boolean>,
  ): string | undefined {
    if (schema.patternProperties !== undefined) {
      return undefined;
    }
    const { properties, additionalProperties: rest } = schema;
    if (rest === undefined || rest === false) {
      return properties === undefined ? undefined : this.object(properties);
    }
    return this.record(properties ?? {}, rest);
  }

  private union(options: readonly JsonSchema[]): string | undefined {
    const projections = options.map((option) => this.compile(option));
    if (projections.every((projection) => projection === undefined)) {
      return undefined;
    }
    const index = this.unions.length;
    this.unions.push(
      options.map((option) => compileMatcher(option, this.defs)),
    );
    return this.define(
      (name) =>
        `function ${name}(v) { return h.choose(v, u[${index}], ${list(projections)}); }`,
    );
  }

  private intersection(members: readonly JsonSchema[]): string | undefined {
    const projections = members.map((member) => this.compile(member));
    if (projections.includes(undefined)) {
      return undefined;
    }
    return this.define(
      (name) =>
        `function ${name}(v) { return h.mergeAll(v, ${list(projections)}); }`,
    );
  }

  private record(
    properties: Readonly<Record<string, JsonSchema>>,
    rest: JsonSchema,
  ): string | undefined {
    const known = Object.entries(properties)
      .map(([key, property]) => [key, this.compile(property)] as const)
      .filter(([, projection]) => projection !== undefined);
    const other = this.compile(rest);
    if (known.length === 0 && other === undefined) {
      return undefined;
    }
    const cases = known.map(
      ([key, projection]) =>
        `case ${JSON.stringify(key)}: return ${projection}(v);`,
    );
    const declared = Object.keys(properties).map((key) => JSON.stringify(key));
    return this.define(
      (name) =>
        `function ${name}(v) {\n` +
        `  return h.mapValues(v, (key, v) => {\n` +
        `    switch (key) { ${cases.join(' ')} }\n` +
        `    return ${other === undefined ? 'v' : `[${declared.join(', ')}].includes(key) ? v : ${other}(v)`};\n` +
        `  });\n}`,
    );
  }

  private tuple(
    items: readonly JsonSchema[],
    rest: JsonSchema | undefined,
  ): string | undefined {
    const projections = items.map((item) => this.compile(item));
    const other = rest === undefined ? undefined : this.compile(rest);
    if ([...projections, other].every((item) => item === undefined)) {
      return undefined;
    }
    return this.define(
      (name) =>
        `function ${name}(v) { return h.mapItems(v, ${list(projections)}, ${other}); }`,
    );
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

  private array(items: JsonSchema | undefined): string | undefined {
    const item = items === undefined ? undefined : this.compile(items);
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

function isComposed(schema: Exclude<JsonSchema, boolean>): boolean {
  return (
    schema.type === undefined &&
    schema.properties === undefined &&
    (schema.anyOf ?? schema.oneOf ?? schema.allOf) !== undefined
  );
}

function list(projections: readonly (string | undefined)[]): string {
  return `[${projections.map((name) => name ?? 'undefined').join(', ')}]`;
}

function nullableInner(
  schema: Exclude<JsonSchema, boolean>,
): JsonSchema | undefined {
  const options = isComposed(schema)
    ? (schema.anyOf ?? schema.oneOf)
    : undefined;
  if (options?.length === 2) {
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
  return new Function('h', 'u', compiler.source(entry))(
    projections,
    compiler.unions,
  ) as Projection;
}

export function compileSerializer(schema: JsonSchema): Serializer {
  const project = compileProjection(schema);
  return project === undefined
    ? (value) => JSON.stringify(value)
    : (value) => JSON.stringify(project(value));
}
