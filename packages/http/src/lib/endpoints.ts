import type { HttpMethod } from './routes.js';

/** A route's method, full path, and request and response schemas, as types for `createClient()`. */
export interface Endpoint<
  Method extends HttpMethod = HttpMethod,
  Path extends string = string,
  Query = unknown,
  Body = unknown,
  Response = unknown,
> {
  readonly method: Method;
  readonly path: Path;
  readonly query: Query;
  readonly body: Body;
  readonly response: Response;
}

type TrimEnd<Path extends string> = Path extends `${infer Head}/`
  ? TrimEnd<Head>
  : Path;

type Normalized<Path extends string> =
  TrimEnd<Path> extends ''
    ? '/'
    : TrimEnd<Path> extends `/${string}`
      ? TrimEnd<Path>
      : `/${TrimEnd<Path>}`;

type Joined<Base extends string, Path extends string> = Normalized<`${TrimEnd<
  Normalized<Base>
>}${Normalized<Path> extends '/' ? '' : Normalized<Path>}`>;

type Prefixed<Base extends string, E> =
  E extends Endpoint<
    infer Method,
    infer Path,
    infer Query,
    infer Body,
    infer Response
  >
    ? Endpoint<Method, Joined<Base, Path>, Query, Body, Response>
    : never;

type Known<E> = unknown extends E ? never : Exclude<E, undefined>;

type OwnEndpoints<Node> = Node extends {
  readonly endpoint?: infer E;
}
  ? Known<E>
  : Node extends { readonly endpoints?: infer E }
    ? Known<E>
    : never;

export type EndpointsUnder<Path extends string, Node> = Prefixed<
  Path,
  OwnEndpoints<Node>
>;
