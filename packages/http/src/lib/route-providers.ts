import { inject, provide, type Provider } from '@tessellation/core';

import { HTTP_ROUTES } from './provide-routes.js';
import { HttpRequest } from './request.js';
import type { RouteNode } from './routes.js';

const REQUEST = provide(HttpRequest, {
  useFactory: () => {
    throw new Error('There is a request only while a route answers it.');
  },
});

export function routeProviders(): Provider[][] {
  const routes = inject(HTTP_ROUTES, { optional: true }) ?? [];
  return routes.flatMap((route) => providersWithin(route, []));
}

function providersWithin(
  node: RouteNode,
  inherited: readonly Provider[],
): Provider[][] {
  const providers = [...inherited, ...(node.options.providers ?? [])];
  if (node.kind === 'group') {
    return node.children.flatMap((child) => providersWithin(child, providers));
  }
  return providers.length === 0 ? [] : [[REQUEST, ...providers]];
}
