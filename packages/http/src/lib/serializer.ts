/**
 * Response serialization driven by a route's response schema.
 *
 * Benchmarks on Node 26 showed that V8's `JSON.stringify` (C++, with a
 * vectorized escaping scan) beats any serializer generated in JavaScript on
 * string-heavy payloads: escaping checks alone cost ~28ns per string in JS.
 * So V8 does the serializing, and the schema decides what is serialized: a
 * compiled projection copies only declared properties, so fields a handler
 * returns by accident (such as a password hash) never leak. Projection plus
 * `JSON.stringify` measured within ~5% of `JSON.stringify` alone.
 *
 * Local references (`#/$defs/...`, which Zod emits for schemas named with
 * `.meta({ id })`) are followed, including recursive ones. Parts of a schema
 * without a fixed set of properties (records, open objects, unions other
 * than `T | null`, other references) are passed through as-is.
 */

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

export type Serializer = (value: unknown) => string;
type Projection = (value: unknown) => unknown;

const LOCAL_REF = /^#\/\$defs\/(.+)$/;

class Compiler {
  private readonly functions: string[] = [];
  /** Function names for `$defs` entries, so each is compiled once (and recursion terminates). */
  private readonly definitions = new Map<string, string | undefined>();

  constructor(private readonly defs: Record<string, JsonSchema>) {}

  /**
   * Returns the name of a generated function projecting values of `schema`,
   * or undefined when values pass through unchanged.
   */
  compile(schema: JsonSchema): string | undefined {
    if (typeof schema !== 'object') {
      return undefined;
    }

    if (typeof schema['$ref'] === 'string') {
      return this.reference(schema['$ref']);
    }

    const nullable = nullableInner(schema);
    if (nullable !== undefined) {
      const inner = this.compile(nullable);
      return inner === undefined
        ? undefined
        : this.define(
            (name) =>
              `function ${name}(v) { return v === null ? null : ${inner}(v); }`,
          );
    }

    if (
      schema.type === 'array' &&
      schema.items !== undefined &&
      schema.prefixItems === undefined
    ) {
      const item = this.compile(schema.items);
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

    if (
      schema.type === 'object' &&
      schema.properties !== undefined &&
      !keepsExtraProperties(schema)
    ) {
      const entries = Object.entries(schema.properties).map(
        ([key, property]) => {
          const access = `v[${JSON.stringify(key)}]`;
          const fn = this.compile(property);
          // A literal "__proto__" key would set the prototype; compute it instead.
          const literalKey =
            key === '__proto__'
              ? `[${JSON.stringify(key)}]`
              : JSON.stringify(key);
          return `${literalKey}: ${fn === undefined ? access : `${fn}(${access})`}`;
        },
      );
      return this.define(
        (name) =>
          `function ${name}(v) {\n` +
          `  if (typeof v !== 'object' || v === null || Array.isArray(v) || typeof v.toJSON === 'function') return v;\n` +
          `  return { ${entries.join(', ')} };\n}`,
      );
    }

    return undefined;
  }

  private reference(ref: string): string | undefined {
    const name = LOCAL_REF.exec(ref)?.[1];
    const definition = name === undefined ? undefined : this.defs[name];
    if (name === undefined || definition === undefined) {
      return undefined;
    }
    if (this.definitions.has(name)) {
      return this.definitions.get(name);
    }

    // Reserve a name first, so a definition referring to itself calls it.
    const fn = `d${this.definitions.size}`;
    this.definitions.set(name, fn);
    const body = this.compile(definition);
    if (body === undefined) {
      this.definitions.set(name, undefined);
      // Earlier references (in recursive schemas) need the function to exist.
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

/** For `T | null` (as `anyOf`/`oneOf` or a type list), returns the schema of `T`. */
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

/** Compiles a projection keeping only declared properties, or undefined if none applies. */
export function compileProjection(schema: JsonSchema): Projection | undefined {
  const defs =
    typeof schema === 'object' &&
    typeof schema['$defs'] === 'object' &&
    schema['$defs'] !== null
      ? (schema['$defs'] as Record<string, JsonSchema>)
      : {};
  const compiler = new Compiler(defs);
  const entry = compiler.compile(schema);
  if (entry === undefined) {
    return undefined;
  }
  // Keys are embedded only through JSON.stringify, never as raw source.
  return new Function(compiler.source(entry))() as Projection;
}

/** A serializer for values described by `schema`: projection, then `JSON.stringify`. */
export function compileSerializer(schema: JsonSchema): Serializer {
  const project = compileProjection(schema);
  return project === undefined
    ? (value) => JSON.stringify(value)
    : (value) => JSON.stringify(project(value));
}
