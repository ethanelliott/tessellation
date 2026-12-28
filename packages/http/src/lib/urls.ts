import { inject } from '@tessellation/core';
import { dependsOn } from '@tessellation/core/integration';

import type { CompiledRoute } from './compile.js';
import { HttpConfig } from './config.js';
import { encodeParam } from './path-param.js';
import { parsePattern } from './router.js';

/** Path parameters for {@link urlFor}, by name. */
export type UrlParams = Readonly<Record<string, string | number>>;

export class RouteUrls {
  routes: readonly CompiledRoute[] = [];
  private paths: ReadonlyMap<string, string> | undefined;

  register(routes: readonly CompiledRoute[]): void {
    const paths = new Map<string, string>();
    for (const route of routes) {
      if (route.name === undefined) {
        continue;
      }
      const existing = paths.get(route.name);
      if (existing !== undefined && existing !== route.path) {
        throw new Error(
          `Two routes are named "${route.name}": ${existing} and ${route.path}. A name may only be shared by routes on the same path.`,
        );
      }
      paths.set(route.name, route.path);
    }
    this.paths = paths;
    this.routes = routes;
  }

  build(name: string, params: UrlParams, query?: UrlParams): string {
    if (this.paths === undefined) {
      throw new Error(
        `Cannot build a URL for "${name}" before the HTTP server has started.`,
      );
    }
    const pattern = this.paths.get(name);
    if (pattern === undefined) {
      throw new Error(`No route is named "${name}".`);
    }
    const path = fillPattern(pattern, params, name);
    if (query === undefined) {
      return path;
    }
    const search = new URLSearchParams(
      Object.entries(query).map(([key, value]) => [key, String(value)]),
    ).toString();
    return search === '' ? path : `${path}?${search}`;
  }
}

export function fillPattern(
  pattern: string,
  params: UrlParams,
  name: string,
): string {
  const segments = parsePattern(pattern).map((segment) => {
    if (segment.kind === 'static') {
      return segment.value;
    }
    if (!Object.hasOwn(params, segment.value)) {
      throw new Error(
        `The URL for "${name}" (${pattern}) needs the "${segment.value}" parameter.`,
      );
    }
    const value = params[segment.value];
    const encoded = encodeParam(value, segment.kind);
    if (encoded === undefined) {
      throw new Error(
        `The "${segment.value}" parameter of the URL for "${name}" (${pattern}) cannot be ${JSON.stringify(value)}: it would address another path.`,
      );
    }
    return encoded;
  });
  return `/${segments.join('/')}`;
}

/**
 * The URL path of the route given `name`, with its parameters filled in and
 * encoded, and the server's prefix included. Call it in an injection context
 * once the server has started, such as in a handler.
 *
 * @example
 * ```ts
 * r.get('/:projectId', { name: 'project', handler });
 * r.post('/', {
 *   handler: async ({ body }) => {
 *     const project = await inject(Projects).create(body);
 *     return created(project, urlFor('project', { projectId: project.id }));
 *   },
 * });
 * ```
 */
export function urlFor(
  name: string,
  params: UrlParams = {},
  query?: UrlParams,
): string {
  return inject(RouteUrls).build(name, params, query);
}

/**
 * A path as a whole URL, for a mail or another place outside the
 * application: `http.publicUrl` and then the path.
 *
 * ```ts
 * publicUrl(urlFor('project', { projectId }));
 * ```
 */
export function publicUrl(path: string): string {
  const { publicUrl: origin } = inject(HttpConfig);
  if (origin === undefined) {
    throw new Error(
      'Set http.publicUrl to where clients reach the server, such as https://example.com.',
    );
  }
  return origin + path;
}

dependsOn(publicUrl, HttpConfig);
