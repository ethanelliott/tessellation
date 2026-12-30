import type { ApiVersions } from './api-versions.js';
import type { CompiledRoute } from './compile.js';
import { noRoute } from './error-responder.js';
import { type HttpError, methodNotAllowed } from './errors.js';
import type { Reply } from './reply.js';
import { type HttpRequest, requestState } from './request.js';
import { type RouteMatch, Router } from './router.js';

type Found = Extract<RouteMatch<CompiledRoute>, { kind: 'found' }>;

type TableMatch = Found | { kind: 'refused'; error: unknown };

interface RouteAt {
  readonly method: string;
  readonly route: CompiledRoute;
}

export class RouteTable {
  private readonly routers = new Map<
    string | undefined,
    Router<CompiledRoute>
  >();

  constructor(
    routes: readonly CompiledRoute[],
    private readonly versions: ApiVersions | undefined,
  ) {
    if (versions === undefined) {
      const versioned = routes.find((route) => route.versions.length > 0);
      if (versioned !== undefined) {
        throw new Error(
          `${versioned.method} ${versioned.path} has versions, but the API has none: add provideApiVersions() to providers.`,
        );
      }
      this.routers.set(undefined, routerFor(routes));
      return;
    }
    for (const version of versions.list) {
      try {
        this.routers.set(
          version,
          routerFor(versions.routesIn(version, routes)),
        );
      } catch (error) {
        throw new Error(`API version ${version} cannot be served.`, {
          cause: error,
        });
      }
    }
  }

  find(request: HttpRequest): TableMatch {
    let version: string | undefined;
    if (this.versions !== undefined) {
      try {
        version = this.versions.of(request);
      } catch (error) {
        return { kind: 'refused', error };
      }
      requestState(request).apiVersion = version;
    }
    const match = this.routers.get(version)?.find(request.method, request.path);
    if (match?.kind === 'found') {
      return match;
    }
    return {
      kind: 'refused',
      error:
        match?.kind === 'method-not-allowed'
          ? notAllowed(request, match.allowed)
          : noRoute(request),
    };
  }

  describe(request: HttpRequest, reply: Reply): Reply {
    return this.versions?.describe(request, reply) ?? reply;
  }

  routesAt(path: string): RouteAt[] {
    return [...this.routers.values()].flatMap((router) => {
      const match = router.find('\0', path);
      const methods = match.kind === 'method-not-allowed' ? match.allowed : [];
      return methods.flatMap((method) => {
        const found = router.find(method, path);
        return found.kind === 'found' ? [{ method, route: found.value }] : [];
      });
    });
  }
}

function routerFor(routes: readonly CompiledRoute[]): Router<CompiledRoute> {
  const router = new Router<CompiledRoute>();
  for (const route of routes) {
    router.add(route.method, route.path, route);
  }
  return router;
}

function notAllowed(
  { method, path }: HttpRequest,
  allowed: readonly string[],
): HttpError {
  const allow = allowed.join(', ');
  return methodNotAllowed(
    `${method} is not allowed on ${path}; use ${allow}.`,
    {
      headers: { allow },
    },
  );
}
