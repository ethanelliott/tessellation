import type { InferSchemaOutput, StandardSchemaV1 } from '@tessellation/core';

import type { RedirectStatus, Reply } from './reply.js';

type Schema = StandardSchemaV1;
type Output<S> = S extends Schema ? InferSchemaOutput<S> : never;

/** A route's response schema, or schemas by status. */
export type ResponseSchemas = Schema | Readonly<Record<number, Schema>>;

type SuccessStatus = 200 | 201 | 202 | 203 | 206;

type Only<S, All = S> = S extends unknown
  ? [All] extends [S]
    ? S
    : never
  : never;

type PlainStatus<R> = 200 extends keyof R
  ? 200
  : Only<Extract<keyof R, SuccessStatus>>;

type PlainResult<R> =
  Extract<keyof R, SuccessStatus> extends never
    ? undefined
    : Output<R[PlainStatus<R>]>;

type DeclaredResult<R> = R extends Schema
  ? Output<R> | Reply<Output<R>, 200>
  : R extends Readonly<Record<number, Schema>>
    ? | { [S in keyof R & number]: Reply<Output<R[S]>, S> }[keyof R & number]
      | PlainResult<R>
    : unknown;

/**
 * What a handler returns: a body, sent with 200 or the one 2xx status its
 * `response` declares, a `Reply` with any status it declares, `noContent()` or
 * `redirect()`. A route that declares no 2xx body may return `undefined`, which
 * is sent as 204.
 */
export type HandlerResult<R> =
  DeclaredResult<R> | Reply<undefined, 204 | RedirectStatus>;
