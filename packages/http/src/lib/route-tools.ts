import { type StandardSchemaV1, traceHeaders } from '@tessellation/core';

import type { ApiVersions } from './api-versions.js';
import type { CompiledRoute } from './compile.js';
import { jsonSchemaOf } from './json-schema.js';
import { isJsonObject } from './json.js';
import type { HttpRequest } from './request.js';
import type { JsonSchema } from './serializer.js';
import type { TestQuery, TestRequestInit, TestResponse } from './testing.js';
import type { ToolOptions } from './tool-options.js';
import { fillPattern } from './urls.js';

type ObjectSchema = Exclude<JsonSchema, boolean>;

/** A route described as a tool, for a protocol that lists and calls them. */
export interface RouteTool {
  readonly name: string;
  readonly title: string | undefined;
  readonly description: string;
  /** JSON Schema of the arguments: path and query parameters by name, and the request body as `body`. */
  readonly inputSchema: ObjectSchema;
  /** JSON Schema of the response body, when it is always the same object. */
  readonly outputSchema: ObjectSchema | undefined;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly idempotent: boolean;
}

export interface ToolCall {
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
  /** The request the call came in, whose headers and address it is made with. */
  readonly request: HttpRequest;
  /** Aborts the call. */
  readonly signal: AbortSignal;
}

/** The arguments of a tool call do not fit the route. */
export class ToolArgumentError extends Error {
  override readonly name = 'ToolArgumentError';
}

type Send = (
  init: TestRequestInit,
  options: { signal: AbortSignal },
) => Promise<TestResponse>;

interface CompiledTool {
  readonly route: CompiledRoute;
  readonly tool: RouteTool;
  readonly query: ReadonlySet<string>;
}

const NOT_FORWARDED = /^(?:accept|content-|if-|mcp-|sec-websocket)/;
const HOP_BY_HOP = new Set([
  'connection',
  'expect',
  'idempotency-key',
  'keep-alive',
  'range',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** The routes that are tools, and a way to call them through the whole request pipeline. */
export class RouteTools {
  private readonly tools = new Map<
    string | undefined,
    ReadonlyMap<string, CompiledTool>
  >();
  private send: Send | undefined;

  register(
    routes: readonly CompiledRoute[],
    send: Send,
    versions?: ApiVersions,
  ): void {
    this.send = send;
    this.tools.clear();
    if (versions === undefined) {
      this.tools.set(undefined, compileTools(routes));
      return;
    }
    for (const version of versions.list) {
      this.tools.set(version, compileTools(versions.routesIn(version, routes)));
    }
  }

  /** The tools of the API version that `request` asks for. */
  list({ apiVersion }: HttpRequest): RouteTool[] {
    const tools = this.tools.get(apiVersion);
    return [...(tools?.values() ?? [])].map(({ tool }) => tool);
  }

  /**
   * Calls the route in memory, through its middleware, validation and error
   * handling, as the client that sent `request`. Undefined for a name that is
   * not a tool.
   */
  async call(call: ToolCall): Promise<TestResponse | undefined> {
    const found = this.tools.get(call.request.apiVersion)?.get(call.name);
    if (found === undefined || this.send === undefined) {
      return undefined;
    }
    return this.send(
      {
        ...requestFor(found, call.args),
        headers: { ...forwardedHeaders(call.request), ...traceHeaders() },
        remoteAddress: call.request.remoteAddress,
      },
      { signal: call.signal },
    );
  }
}

function forwardedHeaders(request: HttpRequest): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (
      value !== undefined &&
      !HOP_BY_HOP.has(name) &&
      (name === 'accept-language' || !NOT_FORWARDED.test(name))
    ) {
      headers[name] = value;
    }
  }
  if (request.id !== undefined) {
    headers['x-request-id'] = request.id;
  }
  return headers;
}

function requestFor(
  { route, query }: CompiledTool,
  args: Readonly<Record<string, unknown>>,
): TestRequestInit {
  const params: Record<string, string> = {};
  const search: Record<string, TestQuery[string]> = {};
  for (const [name, value] of Object.entries(args)) {
    if (value === undefined || value === null) {
      continue;
    }
    if (route.paramNames.includes(name)) {
      params[name] = textOf(name, value);
    } else if (query.has(name)) {
      search[name] = Array.isArray(value)
        ? value.map((item) => textOf(name, item))
        : textOf(name, value);
    } else if (name !== 'body' || route.body === undefined) {
      throw new ToolArgumentError(`There is no argument "${name}".`);
    }
  }
  return {
    method: route.method,
    path: pathOf(route, params),
    query: search,
    ...(route.body === undefined ? {} : { json: args['body'] ?? null }),
  };
}

function pathOf(route: CompiledRoute, params: Record<string, string>): string {
  try {
    return fillPattern(route.path, params, route.docs.tool?.name ?? route.path);
  } catch (error) {
    throw new ToolArgumentError(
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }
}

function textOf(name: string, value: unknown): string {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return String(value);
  }
  throw new ToolArgumentError(
    `The argument "${name}" must be a string, a number or a boolean.`,
  );
}

function compileTools(
  routes: readonly CompiledRoute[],
): Map<string, CompiledTool> {
  const tools = new Map<string, CompiledTool>();
  for (const route of routes) {
    if (route.docs.tool === undefined) {
      continue;
    }
    const compiled = compileTool(route, route.docs.tool);
    const other = tools.get(compiled.tool.name);
    if (other !== undefined) {
      throw new Error(
        `Two tools are named "${compiled.tool.name}": ${label(other.route)} and ${label(route)}. Set tool: { name } on one.`,
      );
    }
    tools.set(compiled.tool.name, compiled);
  }
  return tools;
}

function compileTool(route: CompiledRoute, options: ToolOptions): CompiledTool {
  if (route.websocket !== undefined || !acceptsJson(route)) {
    throw new Error(
      `${label(route)} cannot be a tool: ${route.websocket === undefined ? 'it does not take its body as JSON' : 'it is a WebSocket'}. Set tool: false on it.`,
    );
  }
  const name = options.name ?? route.docs.operationId ?? defaultName(route);
  if (!/^[\w.-]{1,64}$/.test(name)) {
    throw new Error(
      `${label(route)} has the tool name ${JSON.stringify(name)}: use at most 64 letters, digits, "_", "-" and ".". Set tool: { name }.`,
    );
  }
  const { schema, query } = inputOf(route);
  const reads = route.method === 'GET' || route.method === 'OPTIONS';
  const readOnly = options.readOnly ?? reads;
  return {
    route,
    query,
    tool: {
      name,
      title: options.title ?? route.docs.summary,
      description: options.description ?? describe(route),
      inputSchema: schema,
      outputSchema: outputOf(route),
      readOnly,
      destructive:
        options.destructive ?? (!readOnly && route.method !== 'POST'),
      idempotent:
        options.idempotent ??
        (readOnly || ['DELETE', 'PUT'].includes(route.method)),
    },
  };
}

function acceptsJson({ upload, body, bodyTypes }: CompiledRoute): boolean {
  return (
    upload === undefined && (body === undefined || bodyTypes.includes('json'))
  );
}

function describe(route: CompiledRoute): string {
  const { summary, description } = route.docs;
  const text = [summary, description].filter((part) => part !== undefined);
  return text.length === 0 ? label(route) : text.join('\n\n');
}

function label({ method, path }: CompiledRoute): string {
  return `${method} ${path}`;
}

function defaultName({ method, path }: CompiledRoute): string {
  const words = path.split(/[^\w]+/).filter((word) => word !== '');
  return [method.toLowerCase(), ...words].join('_');
}

function inputOf(route: CompiledRoute): {
  schema: ObjectSchema;
  query: ReadonlySet<string>;
} {
  const input = new InputSchema(route);
  const params = route.paramLevels.map((level) => part(level.schema));
  for (const name of route.paramNames) {
    const declared = params.find((schema) => hasProperty(schema, name));
    input.add(name, declared?.properties?.[name] ?? { type: 'string' }, true);
  }
  const query = route.query === undefined ? undefined : part(route.query);
  const required = new Set(query?.required);
  const names = Object.keys(query?.properties ?? {});
  for (const name of names) {
    input.add(name, query?.properties?.[name] ?? {}, required.has(name));
  }
  const body = route.body === undefined ? undefined : part(route.body);
  if (route.body !== undefined) {
    input.add('body', withoutDefinitions(body ?? {}), true);
  }
  input.define(...params, query, body);
  return { schema: input.schema(), query: new Set(names) };
}

class InputSchema {
  private readonly properties: Record<string, JsonSchema> = {};
  private readonly required: string[] = [];
  private readonly definitions: Record<string, unknown> = {};

  constructor(private readonly route: CompiledRoute) {}

  add(name: string, schema: JsonSchema, required: boolean): void {
    if (Object.hasOwn(this.properties, name)) {
      throw new Error(
        `${label(this.route)} cannot be a tool: two of its path parameters, query parameters and body are named "${name}".`,
      );
    }
    this.properties[name] = schema;
    if (required) {
      this.required.push(name);
    }
  }

  define(...schemas: (ObjectSchema | undefined)[]): void {
    for (const schema of schemas) {
      Object.assign(this.definitions, schema?.['$defs']);
    }
  }

  schema(): ObjectSchema {
    return {
      type: 'object',
      properties: this.properties,
      required: this.required,
      additionalProperties: false,
      ...(Object.keys(this.definitions).length === 0
        ? {}
        : { $defs: this.definitions }),
    };
  }
}

function part(schema: StandardSchemaV1): ObjectSchema | undefined {
  const json = jsonSchemaOf(schema, 'input');
  return json === undefined ? undefined : resolved(json);
}

function hasProperty(schema: ObjectSchema | undefined, name: string): boolean {
  return (
    schema?.properties !== undefined && Object.hasOwn(schema.properties, name)
  );
}

function withoutDefinitions(schema: ObjectSchema): ObjectSchema {
  const rest = { ...schema };
  delete rest['$defs'];
  return rest;
}

/** The schema with a reference at its root replaced by what it refers to. */
function resolved(schema: ObjectSchema): ObjectSchema {
  const rest = { ...schema };
  delete rest['$schema'];
  const { $ref: reference, $defs: definitions } = rest;
  if (typeof reference !== 'string' || !isJsonObject(definitions)) {
    return rest;
  }
  const target = definitions[reference.replace('#/$defs/', '')];
  return isJsonObject(target) ? { ...target, $defs: definitions } : rest;
}

function outputOf({ responses }: CompiledRoute): ObjectSchema | undefined {
  const successes = [...responses].filter(
    ([status]) => status >= 200 && status < 300,
  );
  const schema = successes.length === 1 ? successes.at(0)?.[1] : undefined;
  const json =
    schema === undefined ? undefined : jsonSchemaOf(schema, 'output');
  const output = json === undefined ? undefined : resolved(json);
  return output?.type === 'object' ? output : undefined;
}
