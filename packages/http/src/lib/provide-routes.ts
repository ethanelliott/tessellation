import {
  inject,
  InjectionToken,
  Logger,
  onStart,
  provide,
  type Provider,
} from '@tessellation/core';

import type { Middleware, RouteTree } from './routes.js';

interface HttpApp {
  readonly prefix: string | undefined;
}

export const HTTP_APP = new InjectionToken<HttpApp>('HTTP_APP');

export const HTTP_ROUTES = new InjectionToken<RouteTree[]>('HTTP_ROUTES');

/**
 * Adds route trees to the HTTP server, from whichever module provides them.
 * Routes are matched in provider order.
 *
 * @example
 * ```ts
 * export function provideProjects(): Provider[] {
 *   return [provideRoutes(projectRoutes, taskRoutes), ProjectStore];
 * }
 * ```
 */
export function provideRoutes(...trees: RouteTree[]): Provider[] {
  return [
    ...trees.map((tree) =>
      provide(HTTP_ROUTES, { useValue: tree, multi: true }),
    ),
    onStart(
      () => {
        inject(ServedRoutes).check();
      },
      { commands: false },
    ),
  ];
}

class ServedRoutes {
  private checked = false;

  check(): void {
    if (this.checked) {
      return;
    }
    this.checked = true;
    if (inject(HTTP_APP, { optional: true }) === undefined) {
      inject(Logger)
        .child('http')
        .warn(
          'Routes are provided but not served: add provideHttp() to providers.',
        );
    }
  }
}

export const HTTP_MIDDLEWARE = new InjectionToken<Middleware[]>(
  'HTTP_MIDDLEWARE',
);

/**
 * Adds middleware that runs for every route. Middleware runs in provider
 * order, outermost first, from whichever module provides it.
 *
 * @example
 * ```ts
 * providers: [provideHttpMiddleware(serverTiming), provideHttp()]
 * ```
 */
export function provideHttpMiddleware(...middleware: Middleware[]): Provider[] {
  return middleware.map((entry) =>
    provide(HTTP_MIDDLEWARE, { useValue: entry, multi: true }),
  );
}
