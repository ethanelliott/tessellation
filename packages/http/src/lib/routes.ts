import type {
  InferSchemaOutput,
  Provider,
  StandardSchemaV1,
} from '@tessellation/core';

import type { VersionRange } from './api-versions.js';
import type { Deprecation } from './deprecation.js';
import type { Endpoint, EndpointsUnder, SocketEndpoint } from './endpoints.js';
import {
  eventRoute,
  type EventSchemas,
  type TypedEventSink,
} from './event-routes.js';
import { messageCodec } from './message-codec.js';
import type { RedirectStatus, Reply } from './reply.js';
import type { HttpRequest } from './request.js';
import type { SseOptions, StreamCleanup } from './streaming.js';
import type { ToolOptions } from './tool-options.js';
import type { Upload, UploadBody } from './upload.js';
import {
  captureContext,
  type ErasedHandlers,
  UpgradeReply,
  type WebSocketHandlers,
} from './websocket.js';

type Schema = StandardSchemaV1;
type Output<S> = S extends Schema ? InferSchemaOutput<S> : never;
type MaybePromise<T> = T | Promise<T>;
// eslint-disable-next-line @typescript-eslint/no-generated-empty-object-type -- the params of a path with no parameters.
type Empty = Record<never, never>;
type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** Parameter names in a path, typed as strings: `/:id/*rest` → `{ id; rest }`. */
export type PathParams<Path extends string> =
  Path extends `${string}:${infer Param}/${infer Rest}`
    ? { [K in Param]: string } & PathParams<`/${Rest}`>
    : Path extends `${string}:${infer Param}`
      ? Record<Param, string>
      : Path extends `${string}*${infer Name}`
        ? Record<Name extends '' ? '*' : Name, string>
        : Empty;

type OwnParams<Path extends string, ParamsSchema> = ParamsSchema extends Schema
  ? Omit<PathParams<Path>, keyof Output<ParamsSchema>> & Output<ParamsSchema>
  : PathParams<Path>;

/** A route's response schema, or schemas by status. */
export type ResponseSchemas = Schema | Readonly<Record<number, Schema>>;

type DeclaredResult<R> = R extends Schema
  ? Output<R> | Reply<Output<R>, 200>
  : R extends Readonly<Record<number, Schema>>
    ? | { [S in keyof R & number]: Reply<Output<R[S]>, S> }[keyof R & number]
      | (R extends { readonly 200: infer Ok extends Schema }
          ? Output<Ok>
          : never)
    : unknown;

/**
 * What a handler returns: a body (200) or a `Reply` with a status its
 * `response` declares, or a reply without a body: `undefined` (204),
 * `noContent()` or `redirect()`.
 */
export type HandlerResult<R> =
  DeclaredResult<R> | Reply<undefined, 204 | RedirectStatus> | undefined;

/** A request body format a route accepts. */
export type BodyType = 'json' | 'form' | 'multipart';

/** Query parameters without a schema: repeated keys become arrays. */
export type RawQuery = Record<string, string | string[]>;

export interface RequestContext<Params, Query, Body> {
  readonly params: Params;
  readonly query: Query;
  readonly body: Body;
  readonly request: HttpRequest;
  /** Aborted when the client disconnects or the request times out. */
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
 * Runs around the handler in the request's injection context. `next()`
 * resolves to the reply; return a reply without calling it to answer early.
 */
export type Middleware = (
  context: MiddlewareContext,
  next: () => Promise<Reply>,
) => MaybePromise<Reply>;

/** A route's name, and its OpenAPI documentation. */
export interface RouteDocs {
  /** Names the route, to build its URL with `urlFor()`. */
  name?: string;
  summary?: string;
  description?: string;
  /** Added to the tags of enclosing groups. */
  tags?: readonly string[];
  /** Defaults to the route's `name`. */
  operationId?: string;
  /** Marks the route as deprecated in OpenAPI. With a date, responses tell clients too. */
  deprecated?: boolean | Deprecation;
  /** Leave the route out of the OpenAPI document. */
  hidden?: boolean;
  /**
   * Offer the route as a tool for language models, with `provideMcp()` from
   * `@tessellation/mcp`. Defaults to what the enclosing group says.
   */
  tool?: boolean | ToolOptions;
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
  /** Validates the body, or `upload()` to stream it to the handler. */
  body?: BodySchema;
  /**
   * Body formats the route accepts. Defaults to `['json']`. Form fields are
   * strings, files are `File`s, and repeated fields become arrays.
   */
  accepts?: readonly BodyType[];
  /** Response schemas. Only declared properties are serialized. */
  response?: Response;
  /** The API versions the route is in, with `provideApiVersions()`. Defaults to all of them. */
  versions?: VersionRange;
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
  /** The API versions the routes inside are in, narrowed by their own. */
  versions?: VersionRange;
  middleware?: readonly Middleware[];
  /** Request-scoped providers for every route inside. */
  providers?: readonly Provider[];
  /** OpenAPI tags for every route inside. */
  tags?: readonly string[];
  /** Leave every route inside out of the OpenAPI document. */
  hidden?: boolean;
  /** Offer every route inside as a tool, except those with `tool: false`. */
  tool?: boolean;
}

/** Options for a tree defined with `routes()`. */
export interface TreeOptions<
  ParamsSchema,
  Needs extends string,
> extends GroupOptions<ParamsSchema> {
  /**
   * Path parameters the tree needs from the group it is placed in, such as
   * `['projectId']`. They are typed in its handlers, and checked on start.
   */
  parentParams?: readonly Needs[];
}

export type HttpMethod =
  'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';

type MessageOf<S> = S extends Schema ? Output<S> : string | Uint8Array;

export interface EventRouteOptions<
  Parent,
  Path extends string,
  ParamsSchema,
  QuerySchema,
  Events extends EventSchemas,
>
  extends RouteDocs, SseOptions {
  params?: ParamsSchema;
  query?: QuerySchema;
  /** The types of event it sends, each with a schema for its data. Only declared properties are sent. */
  events: Events;
  /** The API versions the route is in, with `provideApiVersions()`. Defaults to all of them. */
  versions?: VersionRange;
  middleware?: readonly Middleware[];
  /** Providers created once per stream, in a child of the app injector. */
  providers?: readonly Provider[];
  /** Starts sending events. Returns a function to call when the stream ends, if there is something to clean up. */
  open: (
    events: TypedEventSink<Events>,
    context: RequestContext<
      Simplify<Parent & OwnParams<Path, ParamsSchema>>,
      QuerySchema extends Schema ? Output<QuerySchema> : RawQuery,
      undefined
    >,
  ) => StreamCleanup;
}

export interface WebSocketRouteOptions<
  Parent,
  Path extends string,
  ParamsSchema,
  QuerySchema,
  Data,
  Received,
  Sent,
> extends WebSocketHandlers<Data, MessageOf<Received>, MessageOf<Sent>> {
  params?: ParamsSchema;
  query?: QuerySchema;
  /** The API versions the route is in. Browsers can't set a header here, so ask for the default. */
  versions?: VersionRange;
  /**
   * Validates each message a client sends, which it sends as JSON. The
   * `message` handler gets the result.
   */
  receives?: Received;
  /**
   * What the endpoint sends, as JSON with only the declared properties. With
   * this or `receives`, `createClient()` can `connect()` to it.
   */
  sends?: Sent;
  /** Runs before the upgrade. */
  middleware?: readonly Middleware[];
  providers?: readonly Provider[];
  /**
   * The subprotocols this endpoint speaks, such as `graphql-transport-ws`.
   * The first one the client offers that is listed becomes `socket.protocol`;
   * a client that offers only others is refused with 400. When left out, the
   * first one offered is accepted, whatever it is.
   */
  protocols?: readonly string[];
  /** Returns the connection's `data`, or throws to refuse it. */
  upgrade?: (
    context: RequestContext<
      Simplify<Parent & OwnParams<Path, ParamsSchema>>,
      QuerySchema extends Schema ? Output<QuerySchema> : RawQuery,
      undefined
    >,
  ) => Data | Promise<Data>;
}

interface ErasedRouteOptions extends RouteDocs {
  readonly params?: Schema;
  readonly query?: Schema;
  readonly body?: Schema | UploadBody;
  readonly accepts?: readonly BodyType[];
  readonly response?: ResponseSchemas;
  readonly versions?: VersionRange;
  readonly middleware?: readonly Middleware[];
  readonly providers?: readonly Provider[];
  readonly handler: (
    context: RequestContext<unknown, unknown, unknown>,
  ) => MaybePromise<unknown>;
  readonly websocket?: ErasedHandlers;
  readonly events?: EventSchemas;
  readonly protocols?: readonly string[];
}

export interface RouteDefinition<E = unknown> {
  readonly kind: 'route';
  readonly method: HttpMethod;
  readonly path: string;
  readonly options: ErasedRouteOptions;
  /** Type-only: the route's request and response types, for `createClient()`. */
  readonly endpoint?: E;
}

export interface GroupDefinition<E = unknown> {
  readonly kind: 'group';
  readonly path: string;
  readonly options: TreeOptions<Schema | undefined, string>;
  readonly children: readonly RouteNode[];
  /** Type-only: the endpoints inside, for `createClient()`. */
  readonly endpoints?: E;
}

export type RouteNode = RouteDefinition | GroupDefinition;

/** A group of routes, needing `Expects` params from the group it is placed in. */
export interface RouteTree<
  Expects = Empty,
  E = unknown,
> extends GroupDefinition<E> {
  /** Type-only marker, contravariant in `Expects`. */
  readonly __expects?: (params: Expects) => void;
}

type Child<Params> = RouteDefinition | RouteTree<Params>;

type Build<Params, C extends Child<Params> = Child<Params>> = (
  r: RouteBuilder<Params>,
) => readonly C[];

/** Defines routes, typed with the params of enclosing groups. */
export class RouteBuilder<Params> {
  get<
    const Path extends string,
    P extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    R extends ResponseSchemas | undefined = undefined,
  >(
    path: Path,
    options: RouteOptions<Params, Path, P, Q, undefined, R>,
  ): RouteDefinition<Endpoint<'GET', Path, Q, undefined, R>> {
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
  ): RouteDefinition<Endpoint<'POST', Path, Q, B, R>> {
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
  ): RouteDefinition<Endpoint<'PUT', Path, Q, B, R>> {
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
  ): RouteDefinition<Endpoint<'PATCH', Path, Q, B, R>> {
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
  ): RouteDefinition<Endpoint<'DELETE', Path, Q, B, R>> {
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
  ): RouteDefinition<Endpoint<'OPTIONS', Path, Q, undefined, R>> {
    return route('OPTIONS', path, options);
  }

  /**
   * A WebSocket endpoint. Handlers run in the upgrade request's async context.
   *
   * ```ts
   * r.websocket('/rooms/:room', {
   *   middleware: [authenticated()],
   *   upgrade: ({ params }) => ({ room: params.room, user: principal().id }),
   *   open: (socket) =>
   *     socket.subscribe(inject(ChatMessages), { key: socket.data.room }),
   *   message: (socket, text) =>
   *     inject(ChatMessages).publish({ room: socket.data.room, text }),
   * })
   * ```
   */
  websocket<
    const Path extends string,
    P extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
    D = undefined,
    In extends Schema | undefined = undefined,
    Out extends Schema | undefined = undefined,
  >(
    path: Path,
    options: WebSocketRouteOptions<Params, Path, P, Q, D, In, Out>,
  ): RouteDefinition<SocketEndpoint<Path, Q, In, Out>> {
    const { upgrade, receives, sends, ...others } = options;
    const { open, message, invalid, close, ...rest } = others;
    return route('GET', path, {
      ...rest,
      hidden: true,
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the engine passes each connection the data its upgrade() returned.
      websocket: {
        open,
        message,
        invalid,
        close,
        codec: messageCodec(receives, sends),
      } as ErasedHandlers,
      handler: async (context: never) => {
        const data = upgrade === undefined ? undefined : await upgrade(context);
        return new UpgradeReply(data, captureContext());
      },
    });
  }

  /**
   * A stream of server-sent events with declared types, which
   * `createClient()` reads with `events()`. For events without schemas,
   * return `sse()` from a `get` route.
   *
   * ```ts
   * r.events('/orders/events', {
   *   events: { order: Order },
   *   open: (events) =>
   *     events.subscribe(inject(OrderEvents), { event: 'order' }),
   * })
   * ```
   */
  events<
    const Path extends string,
    const E extends EventSchemas,
    P extends Schema | undefined = undefined,
    Q extends Schema | undefined = undefined,
  >(
    path: Path,
    options: EventRouteOptions<Params, Path, P, Q, E>,
  ): RouteDefinition<Endpoint<'EVENTS', Path, Q, undefined, E>> {
    return route('GET', path, eventRoute(options));
  }

  /** A nested group whose settings apply to its children. */
  group<
    const Path extends string,
    C extends Child<Simplify<Params & PathParams<Path>>>,
  >(
    path: Path,
    build: Build<Simplify<Params & PathParams<Path>>, C>,
  ): GroupDefinition<EndpointsUnder<Path, C>>;
  group<
    const Path extends string,
    C extends Child<Simplify<Params & OwnParams<Path, P>>>,
    P extends Schema | undefined = undefined,
  >(
    path: Path,
    options: GroupOptions<P>,
    build: Build<Simplify<Params & OwnParams<Path, P>>, C>,
  ): GroupDefinition<EndpointsUnder<Path, C>>;
  group(
    path: string,
    optionsOrBuild: GroupOptions<Schema | undefined> | Build<never>,
    build?: Build<never>,
  ): GroupDefinition {
    return group(path, optionsOrBuild, build);
  }
}

const builder = new RouteBuilder<never>();

function route(
  method: HttpMethod,
  path: string,
  options: object,
): RouteDefinition<never> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the builder's overloads type the options; the router stores them erased.
  const erased = options as ErasedRouteOptions;
  if (typeof erased.handler !== 'function') {
    throw new TypeError(`Route ${method} ${path} needs a handler function.`);
  }
  return { kind: 'route', method, path, options: erased };
}

function group(
  path: string,
  optionsOrBuild: TreeOptions<Schema | undefined, string> | Build<never>,
  build?: Build<never>,
): GroupDefinition<never> {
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

interface RoutesFunction {
  <const Path extends string, C extends Child<Simplify<PathParams<Path>>>>(
    path: Path,
    build: Build<Simplify<PathParams<Path>>, C>,
  ): RouteTree<Empty, EndpointsUnder<Path, C>>;
  <
    const Path extends string,
    C extends Child<Simplify<Record<Needs, string> & OwnParams<Path, P>>>,
    P extends Schema | undefined = undefined,
    const Needs extends string = never,
  >(
    path: Path,
    options: TreeOptions<P, Needs>,
    build: Build<Simplify<Record<Needs, string> & OwnParams<Path, P>>, C>,
  ): RouteTree<Record<Needs, string>, EndpointsUnder<Path, C>>;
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
 * A tree is placed in another by listing it among the routes. One that needs
 * path parameters from where it is placed names them in `parentParams`:
 *
 * ```ts
 * export const postRoutes = routes('/posts', { parentParams: ['userId'] }, (r) => [
 *   r.get('/', { handler: ({ params }) => inject(Posts).by(params.userId) }),
 * ]);
 * routes('/users/:userId', (r) => [postRoutes]);
 * ```
 */
export const routes: RoutesFunction = (
  path: string,
  optionsOrBuild: TreeOptions<Schema | undefined, string> | Build<never>,
  build?: Build<never>,
) => group(path, optionsOrBuild, build);
