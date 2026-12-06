import type { StandardSchemaV1 } from '@tessellation/core';

import type { CompiledRoute } from './compile.js';
import { statusText } from './errors.js';
import { jsonSchemaOf } from './json-schema.js';
import { parsePattern } from './router.js';
import type { BodyType } from './routes.js';
import type { JsonSchema } from './serializer.js';

type ObjectSchema = Exclude<JsonSchema, boolean>;

export interface OpenApiInfo {
  title: string;
  version: string;
  description?: string;
}

export interface OpenApiDocument {
  openapi: '3.1.0';
  info: OpenApiInfo;
  paths: Record<string, Record<string, unknown>>;
  components: {
    schemas: Record<string, unknown>;
    securitySchemes?: Record<string, unknown>;
  };
}

const PROBLEM_REF = '#/components/schemas/ProblemDetails';

const MEDIA_TYPES: Record<BodyType, string> = {
  json: 'application/json',
  form: 'application/x-www-form-urlencoded',
  multipart: 'multipart/form-data',
};

const PROBLEM_SCHEMA: ObjectSchema = {
  type: 'object',
  description: 'RFC 9457 problem details: the body of every error response.',
  properties: {
    type: {
      type: 'string',
      description: 'A URI identifying the problem type.',
    },
    title: { type: 'string', description: 'The status text.' },
    status: { type: 'integer' },
    code: {
      type: 'string',
      description: 'A stable, machine-readable error code.',
    },
    detail: { type: 'string', description: 'What went wrong, for people.' },
    instance: { type: 'string', description: 'The request path.' },
    requestId: { type: 'string' },
    traceId: { type: 'string' },
    causes: {
      type: 'array',
      description: 'The chain of errors that led to this one, outermost first.',
      items: {
        type: 'object',
        properties: {
          status: { type: 'integer' },
          code: { type: 'string' },
          name: { type: 'string' },
          detail: { type: 'string' },
        },
        required: ['detail'],
      },
    },
    issues: {
      type: 'array',
      description: 'Validation problems, for 400 responses.',
      items: {
        type: 'object',
        properties: {
          in: { type: 'string', enum: ['params', 'query', 'body'] },
          path: { type: 'string' },
          message: { type: 'string' },
        },
        required: ['in', 'path', 'message'],
      },
    },
  },
  required: ['type', 'title', 'status', 'code', 'detail'],
};

/** Builds an OpenAPI 3.1 document from compiled routes. */
export function buildOpenApi(
  routes: readonly CompiledRoute[],
  info: OpenApiInfo,
  securitySchemes: Readonly<Record<string, unknown>> = {},
): OpenApiDocument {
  // Secured routes accept any of the configured schemes.
  const security = Object.keys(securitySchemes).map((name) => ({ [name]: [] }));
  const components = new Components();
  const paths: OpenApiDocument['paths'] = {};

  for (const route of routes) {
    if (route.docs.hidden) {
      continue;
    }
    const path = openApiPath(route.path);
    paths[path] ??= {};
    const op = operation(route, components);
    if (route.docs.secured && security.length > 0) {
      op['security'] = security;
    }
    (paths[path] as Record<string, unknown>)[route.method.toLowerCase()] = op;
  }

  return {
    openapi: '3.1.0',
    info: { ...info },
    paths,
    components: {
      schemas: components.schemas,
      ...(security.length > 0
        ? { securitySchemes: { ...securitySchemes } }
        : {}),
    },
  };
}

function operation(
  route: CompiledRoute,
  components: Components,
): Record<string, unknown> {
  const { docs } = route;
  const op: Record<string, unknown> = {};

  if (docs.operationId !== undefined) op['operationId'] = docs.operationId;
  if (docs.summary !== undefined) op['summary'] = docs.summary;
  if (docs.description !== undefined) op['description'] = docs.description;
  if (docs.tags.length > 0) op['tags'] = docs.tags;
  if (docs.deprecated) op['deprecated'] = true;

  const parameters = [
    ...pathParameters(route, components),
    ...queryParameters(route, components),
  ];
  if (parameters.length > 0) {
    op['parameters'] = parameters;
  }

  if (route.upload !== undefined) {
    const binary = { schema: { type: 'string', format: 'binary' } };
    op['requestBody'] = {
      required: true,
      content: Object.fromEntries(
        (route.upload.types ?? ['application/octet-stream']).map((type) => [
          type,
          binary,
        ]),
      ),
    };
  } else if (route.body !== undefined) {
    const schema = components.embed(route.body, 'input');
    op['requestBody'] = {
      required: true,
      content: Object.fromEntries(
        route.bodyTypes.map((type) => [MEDIA_TYPES[type], { schema }]),
      ),
    };
  }

  const responses: Record<string, unknown> = {};
  for (const [status, schema] of [...route.responses].sort(
    ([a], [b]) => a - b,
  )) {
    responses[String(status)] = {
      description: statusText(status),
      content: {
        'application/json': { schema: components.embed(schema, 'output') },
      },
    };
  }
  if (route.responses.size === 0) {
    responses['200'] = { description: statusText(200) };
  }

  const validates =
    route.paramLevels.length > 0 ||
    route.query !== undefined ||
    route.body !== undefined;
  // Every error, from any route, has the same shape.
  components.schemas['ProblemDetails'] ??= PROBLEM_SCHEMA;
  const problemContent = {
    'application/problem+json': { schema: { $ref: PROBLEM_REF } },
  };
  const problem = (description: string): Record<string, unknown> => ({
    description,
    content: problemContent,
  });
  if (validates) {
    responses['400'] ??= problem('The request is invalid.');
  }
  if (route.body !== undefined || route.upload !== undefined) {
    // Only routes with a body schema or upload() read the body.
    responses['413'] ??= problem('The request body is too large.');
  }
  if (route.body !== undefined || route.upload?.types !== undefined) {
    responses['415'] ??= problem(
      'The request body is not in a format this route accepts.',
    );
  }
  for (const [status, error] of route.docs.errors) {
    responses[String(status)] ??= {
      ...problem(error.description),
      ...(error.headers === undefined ? {} : { headers: error.headers }),
    };
  }
  responses['default'] ??= {
    description: 'An error, as problem details.',
    content: problemContent,
  };
  op['responses'] = responses;

  return op;
}

function pathParameters(
  route: CompiledRoute,
  components: Components,
): unknown[] {
  const schemas = new Map<string, unknown>();
  for (const level of route.paramLevels) {
    const json = components.inline(level.schema, 'input');
    for (const name of level.names) {
      const property = json?.properties?.[name];
      if (property !== undefined) {
        schemas.set(name, property);
      }
    }
  }

  return route.paramNames.map((name) => ({
    name,
    in: 'path',
    required: true,
    schema: schemas.get(name) ?? { type: 'string' },
  }));
}

function queryParameters(
  route: CompiledRoute,
  components: Components,
): unknown[] {
  if (route.query === undefined) {
    return [];
  }
  const json = components.inline(route.query, 'input');
  const required = new Set(
    Array.isArray(json?.['required']) ? (json['required'] as string[]) : [],
  );

  return Object.entries(json?.properties ?? {}).map(([name, schema]) => {
    const parameter: Record<string, unknown> = {
      name,
      in: 'query',
      required: required.has(name),
      schema,
    };
    if (
      typeof schema === 'object' &&
      typeof schema['description'] === 'string'
    ) {
      parameter['description'] = schema['description'];
    }
    return parameter;
  });
}

/** `/users/:id/*rest` → `/users/{id}/{rest}`. */
function openApiPath(pattern: string): string {
  const segments = parsePattern(pattern).map((segment) =>
    segment.kind === 'static' ? segment.value : `{${segment.value}}`,
  );
  return `/${segments.join('/')}`;
}

/**
 * Collects shared schemas. Definitions (`$defs`) inside a schema are moved to
 * `components.schemas` under unique names, and their `$ref`s rewritten, so
 * references resolve against the OpenAPI document.
 */
class Components {
  readonly schemas: Record<string, unknown> = {};

  /** A schema for use in the document, or `{}` if it cannot be expressed. */
  embed(schema: StandardSchemaV1, io: 'input' | 'output'): unknown {
    return this.inline(schema, io) ?? {};
  }

  inline(
    schema: StandardSchemaV1,
    io: 'input' | 'output',
  ): ObjectSchema | undefined {
    const json = jsonSchemaOf(schema, io);
    if (json === undefined) {
      return undefined;
    }

    const rest: ObjectSchema = { ...json };
    const $defs = rest['$defs'] as Record<string, unknown> | undefined;
    delete rest['$schema'];
    delete rest['$defs'];
    if ($defs === undefined) {
      return rest;
    }

    // Start by keeping each definition's own name. A name already used by an
    // identical component is shared; a different schema with the same name
    // gets a suffix. Renaming changes references, so repeat until stable.
    const renames = new Map(
      Object.keys($defs).map((name) => [name, sanitize(name)]),
    );
    const rewrite = (value: unknown): unknown =>
      JSON.parse(
        JSON.stringify(value).replace(
          /"#\/\$defs\/([^"]+)"/g,
          (_match, name: string) =>
            JSON.stringify(`#/components/schemas/${renames.get(name) ?? name}`),
        ),
      );

    let rewritten = new Map<string, unknown>();
    for (let changed = true; changed;) {
      changed = false;
      rewritten = new Map(
        Object.entries($defs).map(([name, def]) => [name, rewrite(def)]),
      );
      for (const [name, definition] of rewritten) {
        const target = renames.get(name) as string;
        const existing = this.schemas[target];
        if (
          existing !== undefined &&
          JSON.stringify(existing) !== JSON.stringify(definition)
        ) {
          renames.set(name, this.freeName(target, renames));
          changed = true;
        }
      }
    }

    for (const [name, definition] of rewritten) {
      this.schemas[renames.get(name) as string] = definition;
    }
    return rewrite(rest) as ObjectSchema;
  }

  /** `base_2`, `base_3`, ...: the first not used by a component or another rename. */
  private freeName(base: string, renames: Map<string, string>): string {
    const taken = new Set([...Object.keys(this.schemas), ...renames.values()]);
    let suffix = 2;
    while (taken.has(`${base}_${suffix}`)) {
      suffix += 1;
    }
    return `${base}_${suffix}`;
  }
}

function sanitize(name: string): string {
  return name.replace(/[^\w.-]/g, '_');
}
