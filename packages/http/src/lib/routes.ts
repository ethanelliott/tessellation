import type {
  InferSchemaOutput,
  Provider,
  StandardSchemaV1,
} from '@tessellation/core';

import type { Reply } from './reply.js';
import type { HttpRequest } from './request.js';
import type { Upload, UploadBody } from './upload.js';
import {
  captureContext,
  UpgradeReply,
  type WebSocketHandlers,
} from './websocket.js';

type Schema = StandardSchemaV1;
type Output<S> = S extends Schema ? InferSchemaOutput<S> : never;
type Simplify<T> = { [K in keyof T]: T[K] } & {};
type MaybePromise<T> = T | Promise<T>;
/** An object type with no keys. */
type Empty = Record<never, never>;

/** Parameter names in a path, typed as strings: `/:id/*rest` → `{ id; rest }`. */
export type PathParams<Path extends string> =
  Path extends `${string}:${infer Param}/${infer Rest}`
    ? { [K in Param]: string } & PathParams<`/${Rest}`>
    : Path extends `${string}:${infer Param}`
      ? { [K in Param]: string }
      : Path extends `${string}*${infer Name}`
        ? { [K in Name extends '' ? '*' : Name]: string }
        : Empty;

/** Params introduced by a path segment, with a schema's output replacing strings. */
type OwnParams<Path extends string, ParamsSchema> = ParamsSchema extends Schema
  ? Omit<PathParams<Path>, keyof Output<ParamsSchema>> & Output<ParamsSchema>
  : PathParams<Path>;

/** One schema for 200, or schemas per status code. */
export type ResponseSchemas = Schema | { readonly [status: number]: Schema };

type ResponseBody<R> = R extends Schema
  ? Output<R>
  : R extends { readonly [status: number]: Schema }
    ? Output<R[keyof R]>
    : unknown;

/**
 * What a handler may return: a body (sent as 200), a `Reply` for another
 * status or headers, or `undefined` for 204.
 */
export type HandlerResult<R> =
  ResponseBody<R> | Reply<ResponseBody<R>> | Reply<undefined> | undefined;

/**
 * A request body format a route accepts: `json` (`application/json`),
 * `form` (`application/x-www-form-urlencoded`) or `multipart`
 * (`multipart/form-data`).
 */
export type BodyType = 'json' | 'form' | 'multipart';

/** Query parameters without a schema: repeated keys become arrays. */
export type RawQuery = Record<string, string | string[]>;

export interface RequestContext<Params, Query, Body> {
  readonly params: Params;
  readonly query: Query;
  readonly body: Body;
  readonly request: HttpRequest;
  /**
   * Aborted when the client disconnects or the request times out. Pass it
   * to database calls and `fetch` so abandoned work stops.
   */
  readonly signal: AbortSignal;
}

export interface MiddlewareContext {
  readonly request: HttpRequest;
  /** Aborted when the client disconnects or the request times out. */
  readonly signal: AbortSignal;
  /** The matched route's method and full path pattern. */
  readonly route: { readonly method: string; readonly path: string };
}

/**
 * Runs around the handler. Call `next()` to continue; it resolves to the
 * reply (errors thrown later in the chain are already turned into error
 * replies). Return a reply without calling `next()` to answer early, or throw
 * an `HttpError`. Middleware runs in the request's injection context.
 */
export type Middleware = (
  context: MiddlewareContext,
  next: () => Promise<Reply>,
) => MaybePromise<Reply>;

/** OpenAPI documentation for a route. */
export interface RouteDocs {
  summary?: string;
  description?: string;
  /** Added to the tags of enclosing groups. */
  tags?: readonly string[];
  operationId?: string;
  deprecated?: boolean;
  /** Leave the route out of the OpenAPI document. */
  hidden?: boolean;
}

export interface RouteOptions<
  Parent,
  Path extends string,
  ParamsSchema,
  QuerySchema,
  BodySchema,
  Response,
> extends RouteDocs {
  /** Validates (and may convert) this route's own path parameters. */
  params?: ParamsSchema;
  query?: QuerySchema;
  /**
   * Validates the body. It must be JSON unless `accepts` says otherwise;
   * requests with another content type get 415. Or `upload()`, to stream
   * the body to the handler instead of reading it into memory.
   */
  body?: BodySchema;
  /**
   * Body formats the route accepts, `['json']` by default. Form and
   * multipart bodies are validated as an object of their fields: text
   * fields are strings, files (in multipart bodies) are `File`s, and
   * repeated fields become arrays.
   *
   * Browsers send forms from any site without asking first (no CORS
   * preflight), so a route that accepts them and authenticates with cookies
   * needs CSRF protection.
   */
  accepts?: readonly BodyType[];
  /**
   * Response schemas. They document the route and drive fast, compiled JSON
   * serialization that only writes declared properties.
   */
  response?: Response;
  middleware?: readonly Middleware[];
  /** Providers created once per request, in a child of the app injector. */
  providers?: readonly Provider[];
  handler: (
    context: RequestContext<
      Simplify<Parent & OwnParams<Path, ParamsSchema>>,
      QuerySchema extends Schema ? Output<QuerySchema> : RawQuery,
      BodySchema extends UploadBody
        ? Upload
        : BodySchema extends Schema
          ? Output<BodySchema>
          : undefined
    >,
  ) => MaybePromise<HandlerResult<Response>>;
}

export interface GroupOptions<ParamsSchema> {
  /** Validates the group's own path parameters, for every route inside. */
  params?: ParamsSchema;
  middleware?: readonly Middleware[];
  /** Request-scoped providers for every route inside. */
  providers?: readonly Provider[];
  /** OpenAPI tags for every route inside. */
  tags?: readonly string[];
  /** Leave every route inside out of the OpenAPI document. */
  hidden?: boolean;
}

export type HttpMethod =
  'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';

export interface WebSocketRouteOptions<
  Parent,
  Path extends string,
  ParamsSchema,
  QuerySchema,
  Data,
> extends WebSocketHandlers<Data> {
  params?: ParamsSchema;
  query?: QuerySchema;
  /** Runs before the upgrade, like route middleware (authentication, rate limits). */
  middleware?: readonly Middleware[];
  providers?: readonly Provider[];
  /**
   * Accepts the connection and returns its `data`, or throws (such as
   * `unauthorized()`) to refuse it with that response.
   */
  upgrade?: (
    context: RequestContext<
      Simplify<Parent & OwnParams<Path, ParamsSchema>>,
      QuerySchema extends Schema ? Output<QuerySchema> : RawQuery,
      undefined
    >,
  ) => Data | Promise<Data>;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- erased route types */
export interface RouteDefinition {
  readonly kind: 'route';
  readonly method: HttpMethod;
  readonly path: string;
  readonly options: RouteOptions<any, string, any, any, any, any> & {
    websocket?: WebSocketHandlers<any>;
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface GroupDefinition {
  readonly kind: 'group';
  readonly path: string;
  readonly options: GroupOptions<Schema | undefined>;
  readonly children: readonly RouteNode[];
}

export type RouteNode = RouteDefinition | GroupDefinition;

/**
 * A group of routes. `Expects` is the params it needs from where it is
 * included; `include()` checks that the enclosing groups provide them.
 */
export interface RouteTree<
  Expects extends object = Empty,
> extends GroupDefinition {
  /** Type-only marker, contravariant in `Expects`. */
  readonly __expects?: (params: Expects) => void;
}

type Build<Params> = (r: RouteBuilder<Params>) => readonly RouteNode[];

/**
 * Defines routes. Its type parameter is the params already available from
 * enclosing groups; the builder for a group's children carries the group's
 * params too, so handlers see every param on their path, typed.
 */
export class RouteBuilder<Params> {
  get<
    const Path extends string,
    P extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    R extends ResponseSchemas | undefined = undefined,
  >(
    path: Path,
    options: RouteOptions<Params, Path, P, Q, undefined, R>,
  ): RouteDefinition {
    return route('GET', path, options);
  }

  post<
    const Path extends string,
    P extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    B extends Schema | UploadBody | undefined = undefined,
    R extends ResponseSchemas | undefined = undefined,
  >(
    path: Path,
    options: RouteOptions<Params, Path, P, Q, B, R>,
  ): RouteDefinition {
    return route('POST', path, options);
  }

  put<
    const Path extends string,
    P extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    B extends Schema | UploadBody | undefined = undefined,
    R extends ResponseSchemas | undefined = undefined,
  >(
    path: Path,
    options: RouteOptions<Params, Path, P, Q, B, R>,
  ): RouteDefinition {
    return route('PUT', path, options);
  }

  patch<
    const Path extends string,
    P extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    B extends Schema | UploadBody | undefined = undefined,
    R extends ResponseSchemas | undefined = undefined,
  >(
    path: Path,
    options: RouteOptions<Params, Path, P, Q, B, R>,
  ): RouteDefinition {
    return route('PATCH', path, options);
  }

  delete<
    const Path extends string,
    P extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    B extends Schema | UploadBody | undefined = undefined,
    R extends ResponseSchemas | undefined = undefined,
  >(
    path: Path,
    options: RouteOptions<Params, Path, P, Q, B, R>,
  ): RouteDefinition {
    return route('DELETE', path, options);
  }

  options<
    const Path extends string,
    P extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    R extends ResponseSchemas | undefined = undefined,
  >(
    path: Path,
    options: RouteOptions<Params, Path, P, Q, undefined, R>,
  ): RouteDefinition {
    return route('OPTIONS', path, options);
  }

  /**
   * A WebSocket endpoint. The upgrade request goes through middleware and
   * validation like any route; handlers then run in its async context, so
   * `requirePrincipal()` and request log fields keep working.
   *
   * ```ts
   * r.websocket('/rooms/:room', {
   *   middleware: [authenticated()],
   *   upgrade: ({ params }) => ({ room: params.room, user: requirePrincipal().id }),
   *   open: (socket) => socket.subscribe(socket.data.room),
   *   message: (socket, text) => socket.publish(socket.data.room, text),
   * })
   * ```
   */
  websocket<
    const Path extends string,
    P extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    D = undefined,
  >(
    path: Path,
    options: WebSocketRouteOptions<Params, Path, P, Q, D>,
  ): RouteDefinition {
    const { upgrade, open, message, close, ...rest } = options;
    return route('GET', path, {
      ...rest,
      hidden: true,
      websocket: { open, message, close } as WebSocketHandlers<unknown>,
      handler: async (context: never) => {
        const data = upgrade === undefined ? undefined : await upgrade(context);
        // Captured here, inside middleware, so handlers see what it set up.
        return new UpgradeReply(data, captureContext());
      },
    });
  }

  /** A nested group: its path, params, middleware and providers apply to its children. */
  group<const Path extends string>(
    path: Path,
    build: Build<Simplify<Params & PathParams<Path>>>,
  ): GroupDefinition;
  group<const Path extends string, P extends Schema | undefined = undefined>(
    path: Path,
    options: GroupOptions<P>,
    build: Build<Simplify<Params & OwnParams<Path, P>>>,
  ): GroupDefinition;
  group(
    path: string,
    optionsOrBuild: GroupOptions<Schema | undefined> | Build<never>,
    build?: Build<never>,
  ): GroupDefinition {
    return group(path, optionsOrBuild, build);
  }

  /** Includes routes defined elsewhere, such as in another file. */
  include(tree: RouteTree<Params & object>): GroupDefinition {
    return tree;
  }
}

const builder = new RouteBuilder<never>();

/** Builds a definition; typed options are erased here, once. */
function route(
  method: HttpMethod,
  path: string,
  options: object,
): RouteDefinition {
  const erased = options as RouteDefinition['options'];
  if (typeof erased.handler !== 'function') {
    throw new Error(`Route ${method} ${path} needs a handler function.`);
  }
  return { kind: 'route', method, path, options: erased };
}

function group(
  path: string,
  optionsOrBuild: GroupOptions<Schema | undefined> | Build<never>,
  build?: Build<never>,
): GroupDefinition {
  const options = typeof optionsOrBuild === 'function' ? {} : optionsOrBuild;
  const buildChildren =
    typeof optionsOrBuild === 'function' ? optionsOrBuild : build;
  if (buildChildren === undefined) {
    throw new Error(
      `Group "${path}" needs a function that returns its routes.`,
    );
  }
  return { kind: 'group', path, options, children: buildChildren(builder) };
}

interface RoutesFunction<Expects extends object> {
  <const Path extends string>(
    path: Path,
    build: Build<Simplify<Expects & PathParams<Path>>>,
  ): RouteTree<Expects>;
  <const Path extends string, P extends Schema | undefined = undefined>(
    path: Path,
    options: GroupOptions<P>,
    build: Build<Simplify<Expects & OwnParams<Path, P>>>,
  ): RouteTree<Expects>;
}

function createRoutes<Expects extends object>(): RoutesFunction<Expects> {
  return ((
    path: string,
    optionsOrBuild: GroupOptions<Schema | undefined> | Build<never>,
    build?: Build<never>,
  ) => group(path, optionsOrBuild, build)) as RoutesFunction<Expects>;
}

/**
 * Defines a tree of routes under a path.
 *
 * ```ts
 * export const userRoutes = routes('/users', (r) => [
 *   r.get('/', { handler: () => inject(UserService).list() }),
 *   r.group('/:userId', { params: z.object({ userId: z.uuid() }) }, (r) => [
 *     r.get('/', { handler: ({ params }) => inject(UserService).get(params.userId) }),
 *   ]),
 * ]);
 * ```
 *
 * Use `routes.withParams<{ userId: string }>()` for routes that are included
 * under a group providing those params.
 */
export const routes: RoutesFunction<Empty> & {
  withParams<Expects extends object>(): RoutesFunction<Expects>;
} = Object.assign(createRoutes<Empty>(), {
  withParams: <Expects extends object>() => createRoutes<Expects>(),
});
