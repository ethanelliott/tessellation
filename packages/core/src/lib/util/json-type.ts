type IsAny<T> = 0 extends 1 & T ? true : false;

type Scalar = boolean | number | string | null | undefined;

type NotJson =
  | ArrayBufferView
  | bigint
  | symbol
  | Promise<unknown>
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>
  | ((...given: never) => unknown);

type OfJson<T> = T extends Scalar
  ? T
  : T extends { toJSON: () => infer J }
    ? J
    : T extends NotJson
      ? never
      : T extends readonly unknown[]
        ? { [K in keyof T]: Json<T[K]> }
        : T extends object
          ? { [K in keyof T as T[K] extends NotJson ? never : K]: Json<T[K]> }
          : T;

/**
 * What a `T` is once it was JSON: a `Date` is a string, and methods are gone.
 *
 * ```ts
 * type Stored = Json<{ id: number; at: Date }>; // { id: number; at: string }
 * ```
 */
export type Json<T> = IsAny<T> extends true ? T : OfJson<T>;
