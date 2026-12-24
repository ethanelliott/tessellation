import type { StandardSchemaV1 } from '@tessellation/core';

import type { EventsOptions } from './client-events.js';
import type {
  ClientSocket,
  SocketHandlers,
  SocketOptions,
} from './client-socket.js';
import type { Endpoint, EndpointMethod } from './endpoints.js';
import type { HttpMethod, PathParams } from './routes.js';
import type { UploadBody } from './upload.js';

type Schema = StandardSchemaV1;
type Types<S extends Schema> = NonNullable<S['~standard']['types']>;
type Input<S> = S extends Schema ? Types<S>['input'] : never;
type Output<S> = S extends Schema ? Types<S>['output'] : never;
type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** Headers in any form `new Headers()` accepts. */
export type HeaderValues = ConstructorParameters<typeof Headers>[0];

/** The type `T` has once sent as JSON and parsed: a `Date` becomes a string. */
export type Json<T> = T extends { toJSON: () => infer J }
  ? J
  : T extends readonly (infer Item)[]
    ? Json<Item>[]
    : T extends object
      ? { [K in keyof T]: Json<T[K]> }
      : T;

type SuccessStatus = 200 | 201 | 202 | 203 | 204 | 206;

type SuccessBodies<R> = {
  [S in keyof R & SuccessStatus]: Json<Output<R[S]>>;
}[keyof R & SuccessStatus];

type OrUnknown<T> = [T] extends [never] ? unknown : T;

/** What a client call resolves to for a route's `response`: its 2xx bodies, as JSON. */
export type ResponseBody<R> = R extends Schema
  ? Json<Output<R>>
  : R extends Readonly<Record<number, Schema>>
    ? OrUnknown<SuccessBodies<R>>
    : unknown;

/** A query parameter value. Arrays repeat the key; `undefined` leaves it out. */
export type QueryValue =
  | string
  | number
  | boolean
  | readonly (string | number | boolean)[]
  | undefined;

type ParamsOption<Path extends string> = keyof PathParams<Path> extends never
  ? { params?: undefined }
  : { params: { readonly [K in keyof PathParams<Path>]: string | number } };

type QueryOption<Q> = Q extends Schema
  ? object extends Input<Q>
    ? { query?: Input<Q> }
    : { query: Input<Q> }
  : { query?: Readonly<Record<string, QueryValue>> };

type BodyOption<B> = B extends UploadBody
  ? { body: FormData | Blob | URLSearchParams }
  : B extends Schema
    ? { body: Input<B> }
    : { body?: undefined };

/** Options for one client call, besides its params, query and body. */
export interface CallOptions {
  /** Headers for this request, on top of the client's. */
  headers?: HeaderValues;
  signal?: AbortSignal;
}

type Options<E> =
  E extends Endpoint<EndpointMethod, infer Path, infer Query, infer Body>
    ? Simplify<
        ParamsOption<Path> & QueryOption<Query> & BodyOption<Body> & CallOptions
      >
    : never;

type Arguments<E> =
  object extends Options<E> ? [options?: Options<E>] : [options: Options<E>];

type At<E, Method extends EndpointMethod, Path> = Extract<
  E,
  { readonly method: Method; readonly path: Path }
>;

type ResponseOf<E> = E extends { readonly response: infer R } ? R : never;

type Call<E, Method extends HttpMethod> = <
  const Path extends At<E, Method, string>['path'],
>(
  path: Path,
  ...options: Arguments<At<E, Method, Path>>
) => Promise<ResponseBody<ResponseOf<At<E, Method, Path>>>>;

/** An event from `events()` of a client: its type, its data as JSON, and the last `id` the server sent. */
export type ClientEvent<Events> = {
  [K in keyof Events & string]: {
    readonly event: K;
    readonly data: Json<Output<Events[K]>>;
    readonly id: string | undefined;
  };
}[keyof Events & string];

type StreamOptions<E> =
  E extends Endpoint<'EVENTS', infer Path, infer Query>
    ? Simplify<
        ParamsOption<Path> &
          QueryOption<Query> &
          EventsOptions &
          Pick<CallOptions, 'headers'>
      >
    : never;

type StreamArguments<E> =
  object extends StreamOptions<E>
    ? [options?: StreamOptions<E>]
    : [options: StreamOptions<E>];

type Received<E> =
  ResponseOf<E> extends Schema ? Json<Output<ResponseOf<E>>> : unknown;

type Sent<E> = E extends { readonly body: infer B } ? Input<B> : never;

type ConnectOptions<E> =
  E extends Endpoint<'WEBSOCKET', infer Path, infer Query>
    ? Simplify<
        ParamsOption<Path> &
          QueryOption<Query> &
          SocketHandlers<Received<E>, Sent<E>> &
          SocketOptions
      >
    : never;

type ConnectArguments<E> =
  object extends ConnectOptions<E>
    ? [options?: ConnectOptions<E>]
    : [options: ConnectOptions<E>];

/** A typed client for the endpoints `E`. Create one with `createClient()`. */
export interface Client<E> {
  get: Call<E, 'GET'>;
  post: Call<E, 'POST'>;
  put: Call<E, 'PUT'>;
  patch: Call<E, 'PATCH'>;
  delete: Call<E, 'DELETE'>;
  /**
   * The events of an `r.events()` route, as they come. When the connection
   * drops or the server ends the stream it connects again, and sends the
   * last `id` it saw. Leaving the loop closes the connection.
   *
   * ```ts
   * for await (const { event, data } of api.events('/orders/events')) {
   *   show(event, data);
   * }
   * ```
   */
  events: <const Path extends At<E, 'EVENTS', string>['path']>(
    path: Path,
    ...options: StreamArguments<At<E, 'EVENTS', Path>>
  ) => AsyncGenerator<
    ClientEvent<ResponseOf<At<E, 'EVENTS', Path>>>,
    void,
    undefined
  >;
  /**
   * Connects to an `r.websocket()` route that has `receives` or `sends`, and
   * connects again when the connection drops.
   *
   * ```ts
   * const room = api.connect('/rooms/:room', {
   *   params: { room: 'lobby' },
   *   message: ({ from, text }) => show(from, text),
   * });
   * room.send({ text: 'hi' });
   * ```
   */
  connect: <const Path extends At<E, 'WEBSOCKET', string>['path']>(
    path: Path,
    ...options: ConnectArguments<At<E, 'WEBSOCKET', Path>>
  ) => ClientSocket<Sent<At<E, 'WEBSOCKET', Path>>>;
}

export type EndpointsOf<Routes> = Routes extends {
  readonly endpoints?: infer E;
}
  ? Exclude<E, undefined>
  : never;
