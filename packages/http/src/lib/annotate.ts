import type { Middleware } from './routes.js';

export function annotate(
  middleware: Middleware,
  annotations: Readonly<Record<symbol, unknown>>,
): Middleware {
  const annotated: Middleware = (context, next) => middleware(context, next);
  for (const key of Object.getOwnPropertySymbols(middleware)) {
    Reflect.set(annotated, key, Reflect.get(middleware, key));
  }
  return Object.assign(annotated, annotations);
}
