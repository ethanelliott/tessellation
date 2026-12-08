import { annotate } from './annotate.js';
import type { HttpMethod, Middleware } from './routes.js';

const METHODS = Symbol('methods');

/** The methods that change state: `POST`, `PUT`, `PATCH` and `DELETE`. */
export const WRITE_METHODS: readonly HttpMethod[] = [
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
];

/**
 * Applies `middleware` only to routes with one of `methods`, wherever it is
 * listed: on a group, in `provideHttpMiddleware()` or on a route. Routes it
 * does not apply to leave it out of their OpenAPI document too.
 *
 * @example
 * ```ts
 * routes('/projects', { middleware: [forMethods(WRITE_METHODS, authenticated())] }, (r) => [
 *   r.get('/', { handler: list }),
 *   r.post('/', { handler: create }),
 * ]);
 * ```
 */
export function forMethods(
  methods: readonly HttpMethod[],
  middleware: Middleware,
): Middleware {
  const allowed = new Set(methods);
  const outer = methodsOf(middleware);
  return annotate(middleware, {
    [METHODS]:
      outer === undefined
        ? allowed
        : new Set([...allowed].filter((method) => outer.has(method))),
  });
}

export function appliesTo(middleware: Middleware, method: HttpMethod): boolean {
  return methodsOf(middleware)?.has(method) ?? true;
}

function methodsOf(middleware: Middleware): ReadonlySet<unknown> | undefined {
  const methods: unknown = Reflect.get(middleware, METHODS);
  return methods instanceof Set ? methods : undefined;
}
