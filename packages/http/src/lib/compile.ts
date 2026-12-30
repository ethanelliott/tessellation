import type { Provider, StandardSchemaV1 } from '@tessellation/core';

import type { VersionRange } from './api-versions.js';
import { acceptedAuth } from './auth/accept-auth.js';
import { SECURED } from './auth/provide-auth.js';
import { checkUploadLimit, ownBodyLimit } from './body-limit-option.js';
import { ownCors } from './cors-option.js';
import type { CorsPolicy } from './cors.js';
import { deprecate } from './deprecation.js';
import { type DocumentedError, documentedErrors } from './documented-errors.js';
import { appliesTo } from './for-methods.js';
import type { ResponseSchemas } from './handler-result.js';
import { checkIdempotent } from './idempotency.js';
import { jsonSchemaOf } from './json-schema.js';
import { checkParams } from './params-check.js';
import { type PlainReplies, plainReplies } from './plain-reply.js';
import { ownRequestTimeout } from './request-timeout-option.js';
import { checkCached } from './response-cache.js';
import type { RouteDocs } from './route-docs.js';
import { parsePattern } from './router.js';
import type {
  BodyType,
  GroupDefinition,
  HttpMethod,
  Middleware,
  RouteDefinition,
  RouteNode,
} from './routes.js';
import { UNLOGGED } from './separate-routes.js';
import { compileSerializer, type Serializer } from './serializer.js';
import type { ToolOptions } from './tool-options.js';
import { UploadBody } from './upload.js';
import { checkProtocols } from './websocket-protocol.js';
import type { ErasedHandlers } from './websocket.js';

type Schema = StandardSchemaV1;

export interface ParamLevel {
  readonly names: readonly string[];
  readonly schema: Schema;
}

export interface CompiledRoute {
  readonly method: HttpMethod;
  readonly path: string;
  readonly name: string | undefined;
  readonly paramNames: readonly string[];
  readonly paramLevels: readonly ParamLevel[];
  readonly query: Schema | undefined;
  readonly body: Schema | undefined;
  readonly bodyTypes: readonly BodyType[];
  readonly upload: UploadBody | undefined;
  readonly bodyLimit: number | undefined;
  readonly requestTimeout: number | undefined;
  readonly cors: CorsPolicy | undefined;
  readonly responses: ReadonlyMap<number, Schema>;
  readonly plain: PlainReplies;
  readonly middleware: readonly Middleware[];
  readonly providers: readonly Provider[];
  readonly handler: RouteDefinition['options']['handler'];
  readonly versions: readonly VersionRange[];
  readonly docs: Omit<RouteDocs, 'deprecated' | 'tool'> & {
    readonly deprecated: boolean;
    readonly tool: ToolOptions | undefined;
    readonly tags: readonly string[];
    readonly secured: boolean;
    readonly accepts: ReadonlySet<string>;
    readonly errors: ReadonlyMap<number, DocumentedError>;
  };
  readonly serializers: Map<number, Serializer>;
  readonly websocket: ErasedHandlers | undefined;
  readonly events: readonly string[] | undefined;
  readonly protocols: readonly string[] | undefined;
  readonly logged: boolean;
  readonly traced: boolean;
}

interface Scope {
  path: string;
  paramLevels: ParamLevel[];
  middleware: Middleware[];
  providers: Provider[];
  versions: VersionRange[];
  tags: string[];
  hidden: boolean;
  tool: ToolOptions | undefined;
  traced: boolean;
  bodyLimit: number | undefined;
  requestTimeout: number | undefined;
  cors: CorsPolicy | undefined;
}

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
    versions: [],
    tags: [],
    hidden: false,
    tool: undefined,
    traced: true,
    bodyLimit: undefined,
    requestTimeout: undefined,
    cors: undefined,
  };

  for (const tree of trees) {
    visit(tree, root, compiled);
  }

  return compiled;
}

function visit(node: RouteNode, parent: Scope, out: CompiledRoute[]): void {
  const scope = nestedScope(node, parent);
  if (node.kind === 'group') {
    checkParentParams(node, parent);
    for (const child of node.children) {
      visit(child, scope, out);
    }
    return;
  }
  out.push(compileRoute(node, scope));
}

function nestedScope(node: RouteNode, scope: Scope): Scope {
  const path = joinPaths(scope.path, node.path);
  const paramLevels = [...scope.paramLevels];
  const paramsSchema = node.options.params;

  if (paramsSchema !== undefined) {
    const names = parameterNames(normalizePath(node.path));
    checkParams(paramsSchema, {
      path,
      ownPath: node.path,
      ownNames: names,
      groupNames: parameterNames(scope.path),
    });
    paramLevels.push({ names, schema: paramsSchema });
  }

  return {
    path,
    paramLevels,
    middleware: [...scope.middleware, ...(node.options.middleware ?? [])],
    providers: [...scope.providers, ...(node.options.providers ?? [])],
    versions: [
      ...scope.versions,
      ...(node.options.versions === undefined ? [] : [node.options.versions]),
    ],
    tags: [...scope.tags, ...(node.options.tags ?? [])],
    hidden: scope.hidden || node.options.hidden === true,
    tool: toolOptions(node.options.tool, scope.tool),
    traced: node.options.trace ?? scope.traced,
    bodyLimit: ownBodyLimit(node.options, path) ?? scope.bodyLimit,
    requestTimeout:
      ownRequestTimeout(node.options, path) ?? scope.requestTimeout,
    cors:
      ownCors(
        node.options,
        node.kind === 'route' ? `${node.method} ${path}` : path,
      ) ?? scope.cors,
  };
}

function toolOptions(
  own: boolean | ToolOptions | undefined,
  inherited: ToolOptions | undefined,
): ToolOptions | undefined {
  if (own === undefined) {
    return inherited;
  }
  if (own === false) {
    return undefined;
  }
  return own === true ? {} : own;
}

function checkParentParams(node: GroupDefinition, parent: Scope): void {
  const available = new Set(parameterNames(parent.path));
  for (const name of node.options.parentParams ?? []) {
    if (!available.has(name)) {
      throw new Error(
        `Routes "${node.path}" need the parameter "${name}" from the group they are placed in, but "${parent.path}" does not have it.`,
      );
    }
  }
}

function parameterNames(pattern: string): string[] {
  return parsePattern(pattern)
    .filter((segment) => segment.kind !== 'static')
    .map((segment) => segment.value);
}

function compileRoute(node: RouteDefinition, scope: Scope): CompiledRoute {
  const { options } = node;
  const { path } = scope;
  const middleware = [
    ...deprecation(`${node.method} ${path}`, options.deprecated),
    ...scope.middleware.filter((entry) => appliesTo(entry, node.method)),
  ];
  checkCached(`${node.method} ${path}`, middleware);
  checkIdempotent(`${node.method} ${path}`, middleware);
  const responses = responseSchemas(options.response);
  const upload = options.body instanceof UploadBody ? options.body : undefined;
  if (upload !== undefined && options.accepts !== undefined) {
    throw new Error(
      `${node.method} ${path} streams its body with upload(), which takes content types itself: use upload({ types }) instead of accepts.`,
    );
  }
  checkUploadLimit(options, upload, `${node.method} ${path}`);
  if (options.protocols !== undefined) {
    checkProtocols(path, options.protocols);
  }
  return {
    method: node.method,
    path,
    name: options.name,
    paramNames: parameterNames(path),
    paramLevels: scope.paramLevels,
    query: options.query,
    body: options.body instanceof UploadBody ? undefined : options.body,
    bodyTypes: upload === undefined ? bodyTypes(node) : [],
    upload,
    bodyLimit: upload?.limit ?? scope.bodyLimit,
    requestTimeout: isTimed(options) ? scope.requestTimeout : 0,
    cors: scope.cors,
    responses,
    plain: plainReplies(responses),
    middleware,
    providers: scope.providers,
    versions: scope.versions,
    handler: options.handler,
    docs: docsOf(node, scope, middleware),
    serializers: serializersFor(responses),
    websocket: options.websocket,
    events: options.events && Object.keys(options.events),
    protocols: options.protocols,
    logged: !middleware.some((entry) => UNLOGGED in entry),
    traced: scope.traced,
  };
}

function isTimed({
  body,
  requestTimeout,
}: RouteDefinition['options']): boolean {
  return !(body instanceof UploadBody) || requestTimeout !== undefined;
}

function docsOf(
  { options }: RouteDefinition,
  scope: Scope,
  middleware: readonly Middleware[],
): CompiledRoute['docs'] {
  return {
    summary: options.summary,
    description: options.description,
    operationId: options.operationId ?? options.name,
    deprecated:
      options.deprecated !== undefined && options.deprecated !== false,
    hidden: scope.hidden,
    tool: scope.tool,
    tags: [...new Set(scope.tags)],
    secured: middleware.some((entry) => SECURED in entry),
    accepts: acceptedAuth(middleware),
    errors: documentedErrors(middleware),
  };
}

function deprecation(
  route: string,
  deprecated: RouteDocs['deprecated'],
): Middleware[] {
  if (typeof deprecated !== 'object') {
    return [];
  }
  const mark = deprecate(route, deprecated);
  return [async (_context, next) => mark(await next())];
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

function responseSchemas(
  response: ResponseSchemas | undefined,
): Map<number, Schema> {
  const result = new Map<number, Schema>();
  if (response === undefined) {
    return result;
  }
  if (isSchema(response)) {
    result.set(200, response);
    return result;
  }
  for (const [status, schema] of Object.entries(response)) {
    const code = Number(status);
    if (!Number.isInteger(code) || code < 100 || code > 599) {
      throw new Error(`Invalid response status "${status}".`);
    }
    result.set(code, schema);
  }
  return result;
}

function isSchema(value: unknown): value is Schema {
  if (typeof value !== 'object' || value === null || !('~standard' in value)) {
    return false;
  }
  const standard: unknown = value['~standard'];
  return (
    typeof standard === 'object' &&
    standard !== null &&
    'validate' in standard &&
    typeof standard.validate === 'function'
  );
}

function normalizePath(path: string): string {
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
