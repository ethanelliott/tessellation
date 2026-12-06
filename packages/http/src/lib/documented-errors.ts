import type { Middleware } from './routes.js';

/** A response header, as OpenAPI describes it. */
export interface DocumentedHeader {
  description: string;
  /** A JSON Schema for the value. */
  schema: Readonly<Record<string, unknown>>;
}

/** An error response that middleware may send, for the OpenAPI document. */
export interface DocumentedError {
  description: string;
  /** Headers sent with it, by name. */
  headers?: Readonly<Record<string, DocumentedHeader>>;
}

/** Error responses by status code. A string is the description. */
export type DocumentedErrors = Readonly<
  Record<number, DocumentedError | string>
>;

const ERRORS = Symbol('errors');

type Documented = Middleware & {
  [ERRORS]?: ReadonlyMap<number, DocumentedError>;
};

/**
 * Records the error responses a middleware may send, so every route using
 * it lists them in the OpenAPI document (as problem details). Returns the
 * same middleware. `authenticated()`, `authorize()` and `rateLimit()` are
 * documented already.
 *
 * ```ts
 * export const requireTenant = (): Middleware =>
 *   documentErrors(
 *     (context, next) => { ...; return next(); },
 *     { 404: 'The tenant does not exist.' },
 *   );
 * ```
 */
export function documentErrors<M extends Middleware>(
  middleware: M,
  errors: DocumentedErrors,
): M {
  const documented = new Map((middleware as Documented)[ERRORS]);
  for (const [status, entry] of Object.entries(errors)) {
    const code = Number(status);
    if (!Number.isInteger(code) || code < 400 || code > 599) {
      throw new Error(
        `documentErrors() takes error statuses (400 to 599), not ${status}.`,
      );
    }
    documented.set(
      code,
      typeof entry === 'string' ? { description: entry } : entry,
    );
  }
  return Object.assign(middleware, { [ERRORS]: documented });
}

/** The error responses documented on any of `middleware`; the first wins. */
export function documentedErrors(
  middleware: readonly Middleware[],
): ReadonlyMap<number, DocumentedError> {
  const errors = new Map<number, DocumentedError>();
  for (const entry of middleware) {
    for (const [status, error] of (entry as Documented)[ERRORS] ?? []) {
      if (!errors.has(status)) {
        errors.set(status, error);
      }
    }
  }
  return errors;
}
