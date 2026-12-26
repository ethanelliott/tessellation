import type { StandardSchemaV1 } from '@tessellation/core';

import type { CompiledRoute } from './compile.js';
import { statusText } from './errors.js';
import { jsonSchemaOf } from './json-schema.js';
import { isJsonObject } from './json.js';
import { parsePattern } from './router.js';
import type { BodyType } from './routes.js';
import { isJsonSchemaObject, type JsonSchema } from './serializer.js';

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

interface VersionHeader {
  readonly name: string;
  readonly version: string;
  readonly required: boolean;
  readonly deprecated: boolean;
}

export interface OpenApiOptions {
  readonly securitySchemes?: Readonly<Record<string, unknown>> | undefined;
  readonly versionHeader?: VersionHeader;
  readonly optInSchemes?: ReadonlySet<string> | undefined;
}

export function buildOpenApi(
  routes: readonly CompiledRoute[],
  info: OpenApiInfo,
  {
    securitySchemes = {},
    versionHeader,
    optInSchemes = new Set(),
  }: OpenApiOptions = {},
): OpenApiDocument {
  const schemes = Object.keys(securitySchemes);
  const components = new Components();
  const paths: OpenApiDocument['paths'] = {};

  for (const route of routes) {
    if (route.docs.hidden === true) {
      continue;
    }
    const path = openApiPath(route.path);
    paths[path] ??= {};
    const op = operation(route, components, versionHeader);
    if (versionHeader?.deprecated === true) {
      op['deprecated'] = true;
    }
    const { secured, accepts } = route.docs;
    if (secured && schemes.length > 0) {
      op['security'] = schemes
        .filter((name) => !optInSchemes.has(name) || accepts.has(name))
        .map((name) => ({ [name]: [] }));
    }
    paths[path][route.method.toLowerCase()] = op;
  }

  return {
    openapi: '3.1.0',
    info: { ...info },
    paths,
    components: {
      schemas: components.schemas,
      ...(schemes.length > 0
        ? { securitySchemes: { ...securitySchemes } }
        : {}),
    },
  };
}

function operation(
  route: CompiledRoute,
  components: Components,
  versionHeader: VersionHeader | undefined,
): Record<string, unknown> {
  const op = metadata(route.docs);
  const parameters = [
    ...pathParameters(route, components),
    ...queryParameters(route, components),
    ...versionParameter(versionHeader),
  ];
  if (parameters.length > 0) {
    op['parameters'] = parameters;
  }
  const body = requestBody(route, components);
  if (body !== undefined) {
    op['requestBody'] = body;
  }
  const responses = successResponses(route, components);
  addErrorResponses(route, responses, components);
  op['responses'] = responses;
  return op;
}

function metadata(docs: CompiledRoute['docs']): Record<string, unknown> {
  const op: Record<string, unknown> = {};
  if (docs.operationId !== undefined) {
    op['operationId'] = docs.operationId;
  }
  if (docs.summary !== undefined) {
    op['summary'] = docs.summary;
  }
  if (docs.description !== undefined) {
    op['description'] = docs.description;
  }
  if (docs.tags.length > 0) {
    op['tags'] = docs.tags;
  }
  if (docs.deprecated) {
    op['deprecated'] = true;
  }
  return op;
}

function requestBody(
  route: CompiledRoute,
  components: Components,
): Record<string, unknown> | undefined {
  if (route.upload !== undefined) {
    const binary = { schema: { type: 'string', format: 'binary' } };
    const types = route.upload.types ?? ['application/octet-stream'];
    return {
      required: true,
      content: Object.fromEntries(types.map((type) => [type, binary])),
    };
  }
  if (route.body === undefined) {
    return undefined;
  }
  const schema = components.embed(route.body, 'input');
  return {
    required: true,
    content: Object.fromEntries(
      route.bodyTypes.map((type) => [MEDIA_TYPES[type], { schema }]),
    ),
  };
}

function successResponses(
  route: CompiledRoute,
  components: Components,
): Record<string, unknown> {
  const responses: Record<string, unknown> = {};
  const sorted = [...route.responses].sort(([a], [b]) => a - b);
  for (const [status, schema] of sorted) {
    responses[String(status)] = {
      description: statusText(status),
      content: {
        'application/json': { schema: components.embed(schema, 'output') },
      },
    };
  }
  if (route.events !== undefined) {
    responses['200'] = {
      description: `A stream of server-sent events: ${route.events.join(', ')}.`,
      content: { 'text/event-stream': { schema: { type: 'string' } } },
    };
  } else if (route.responses.size === 0) {
    responses['200'] = { description: statusText(200) };
  }
  return responses;
}

function addErrorResponses(
  route: CompiledRoute,
  responses: Record<string, unknown>,
  components: Components,
): void {
  components.schemas['ProblemDetails'] ??= PROBLEM_SCHEMA;
  const content = {
    'application/problem+json': { schema: { $ref: PROBLEM_REF } },
  };
  const problem = (description: string): Record<string, unknown> => ({
    description,
    content,
  });
  const hasBody = route.body !== undefined;
  if (hasBody || route.paramLevels.length > 0 || route.query !== undefined) {
    responses['400'] ??= problem('The request is invalid.');
  }
  if (hasBody || route.upload !== undefined) {
    responses['413'] ??= problem('The request body is too large.');
  }
  if (hasBody || route.upload?.types !== undefined) {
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
  responses['default'] ??= problem('An error, as problem details.');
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
  const required = new Set(json?.required);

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

function versionParameter(header: VersionHeader | undefined): unknown[] {
  return header === undefined
    ? []
    : [
        {
          name: header.name,
          in: 'header',
          required: header.required,
          description: 'The version of the API.',
          schema: { type: 'string', enum: [header.version] },
        },
      ];
}

function openApiPath(pattern: string): string {
  const segments = parsePattern(pattern).map((segment) =>
    segment.kind === 'static' ? segment.value : `{${segment.value}}`,
  );
  return `/${segments.join('/')}`;
}

class Components {
  readonly schemas: Record<string, unknown> = {};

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
    const $defs = isJsonObject(rest['$defs']) ? rest['$defs'] : undefined;
    delete rest['$schema'];
    delete rest['$defs'];
    if ($defs === undefined) {
      return rest;
    }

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
        const target = renames.get(name) ?? name;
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
      this.schemas[renames.get(name) ?? name] = definition;
    }
    const result = rewrite(rest);
    return isJsonSchemaObject(result) ? result : rest;
  }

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
