import type { Provider, StandardSchemaV1 } from '@tessellation/core';

import { type DocumentedError, documentedErrors } from './documented-errors.js';
import { jsonSchemaOf } from './json-schema.js';
import { SECURED } from './auth/provide-auth.js';
import { parsePattern } from './router.js';
import type {
  GroupDefinition,
  HttpMethod,
  Middleware,
  RouteDefinition,
  RouteDocs,
  BodyType,
  RouteNode,
} from './routes.js';
import { compileSerializer, type Serializer } from './serializer.js';
import { UploadBody } from './upload.js';
import type { WebSocketHandlers } from './websocket.js';

type Schema = StandardSchemaV1;

/** A level of the path that declared a params schema. */
export interface ParamLevel {
  /** The params introduced by this level's path segment. */
  readonly names: readonly string[];
  readonly schema: Schema;
}

export interface CompiledRoute {
  readonly method: HttpMethod;
  /** Full path pattern, such as `/api/users/:userId`. */
  readonly path: string;
  /** Param names in the order the router returns their values. */
  readonly paramNames: readonly string[];
  readonly paramLevels: readonly ParamLevel[];
  readonly query: Schema | undefined;
  readonly body: Schema | undefined;
  /** Body formats the route accepts. */
  readonly bodyTypes: readonly BodyType[];
  /** Set when the body is streamed to the handler (`upload()`). */
  readonly upload: UploadBody | undefined;
  /** Response schemas by status code. */
  readonly responses: ReadonlyMap<number, Schema>;
  readonly middleware: readonly Middleware[];
  readonly providers: readonly Provider[];
  readonly handler: RouteDefinition['options']['handler'];
  readonly docs: RouteDocs & {
    readonly tags: readonly string[];
    /** Whether middleware on the route requires authentication. */
    readonly secured: boolean;
    /** Error responses its middleware documents, by status. */
    readonly errors: ReadonlyMap<number, DocumentedError>;
  };
  /** Compiled JSON serializers by status code. */
  readonly serializers: Map<number, Serializer>;
  /** Handlers for WebSocket routes. */
  readonly websocket: WebSocketHandlers<unknown> | undefined;
}

interface Scope {
  path: string;
  paramLevels: ParamLevel[];
  middleware: Middleware[];
  providers: Provider[];
  tags: string[];
  hidden: boolean;
}

/** Flattens route trees into routes with their full paths and inherited settings. */
export function compileRoutes(
  trees: readonly GroupDefinition[],
  options: { prefix?: string; middleware?: readonly Middleware[] } = {},
): CompiledRoute[] {
  const compiled: CompiledRoute[] = [];
  const root: Scope = {
    path: normalizePath(options.prefix ?? '/'),
    paramLevels: [],
    middleware: [...(options.middleware ?? [])],
    providers: [],
    tags: [],
    hidden: false,
  };

  for (const tree of trees) {
    visit(tree, root, compiled);
  }

  return compiled;
}

function visit(node: RouteNode, scope: Scope, out: CompiledRoute[]): void {
  const path = joinPaths(scope.path, node.path);
  const levels = [...scope.paramLevels];
  const paramsSchema = node.options.params as Schema | undefined;

  if (paramsSchema !== undefined) {
    const names = parsePattern(normalizePath(node.path))
      .filter((segment) => segment.kind !== 'static')
      .map((segment) => segment.value);
    if (names.length === 0) {
      throw new Error(
        `"${path}" declares a params schema but its own path "${node.path}" has no parameters.`,
      );
    }
    levels.push({ names, schema: paramsSchema });
  }

  const middleware = [...scope.middleware, ...(node.options.middleware ?? [])];
  const providers = [...scope.providers, ...(node.options.providers ?? [])];
  const tags = [...scope.tags, ...(node.options.tags ?? [])];
  const hidden = scope.hidden || node.options.hidden === true;

  if (node.kind === 'group') {
    const child: Scope = {
      path,
      paramLevels: levels,
      middleware,
      providers,
      tags,
      hidden,
    };
    for (const childNode of node.children) {
      visit(childNode, child, out);
    }
    return;
  }

  const { options } = node;
  const responses = responseSchemas(options.response);
  const upload = options.body instanceof UploadBody ? options.body : undefined;
  if (upload !== undefined && options.accepts !== undefined) {
    throw new Error(
      `${node.method} ${path} streams its body with upload(), which takes content types itself: use upload({ types }) instead of accepts.`,
    );
  }
  out.push({
    method: node.method,
    path,
    paramNames: parsePattern(path)
      .filter((segment) => segment.kind !== 'static')
      .map((segment) => segment.value),
    paramLevels: levels,
    query: options.query as Schema | undefined,
    body:
      upload === undefined ? (options.body as Schema | undefined) : undefined,
    bodyTypes: upload === undefined ? bodyTypes(node) : [],
    upload,
    responses,
    middleware,
    providers,
    handler: options.handler,
    docs: {
      summary: options.summary,
      description: options.description,
      operationId: options.operationId,
      deprecated: options.deprecated,
      hidden,
      tags: [...new Set(tags)],
      secured: middleware.some((entry) => SECURED in entry),
      errors: documentedErrors(middleware),
    },
    serializers: serializersFor(responses),
    websocket: options.websocket,
  });
}

const BODY_TYPES: ReadonlySet<string> = new Set(['json', 'form', 'multipart']);

function bodyTypes(node: RouteDefinition): readonly BodyType[] {
  const { accepts, body } = node.options;
  if (accepts === undefined) {
    return ['json'];
  }
  const where = `${node.method} ${node.path}`;
  if (body === undefined) {
    throw new Error(`${where} sets accepts but has no body schema.`);
  }
  if (accepts.length === 0) {
    throw new Error(`${where} must accept at least one body format.`);
  }
  for (const type of accepts) {
    if (!BODY_TYPES.has(type)) {
      throw new Error(
        `${where} accepts an unknown body format ${JSON.stringify(type)}: use json, form or multipart.`,
      );
    }
  }
  return [...new Set(accepts)];
}

/** Serializers for response schemas that can be expressed as JSON Schema. */
function serializersFor(
  responses: Map<number, Schema>,
): Map<number, Serializer> {
  const serializers = new Map<number, Serializer>();
  for (const [status, schema] of responses) {
    const json = jsonSchemaOf(schema, 'output');
    if (json !== undefined) {
      serializers.set(status, compileSerializer(json));
    }
  }
  return serializers;
}

function responseSchemas(response: unknown): Map<number, Schema> {
  const result = new Map<number, Schema>();
  if (response === undefined) {
    return result;
  }
  if (isSchema(response)) {
    result.set(200, response);
    return result;
  }
  for (const [status, schema] of Object.entries(
    response as Record<string, Schema>,
  )) {
    const code = Number(status);
    if (!Number.isInteger(code) || code < 100 || code > 599) {
      throw new Error(`Invalid response status "${status}".`);
    }
    result.set(code, schema);
  }
  return result;
}

export function isSchema(value: unknown): value is Schema {
  return (
    typeof value === 'object' &&
    value !== null &&
    '~standard' in value &&
    typeof (value as Schema)['~standard'].validate === 'function'
  );
}

/** Ensures a leading slash and no trailing slash (except for the root). */
export function normalizePath(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  if (trimmed === '') {
    return '/';
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export function joinPaths(base: string, path: string): string {
  const joined = `${normalizePath(base)}/${normalizePath(path)}`.replace(
    /\/{2,}/g,
    '/',
  );
  return normalizePath(joined);
}
