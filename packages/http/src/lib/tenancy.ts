import { addLogFields, withTenant } from '@tessellation/core';

import { annotate } from './annotate.js';
import { documentErrors } from './documented-errors.js';
import { notFound } from './errors.js';
import { requestHost } from './request-host.js';
import type { Middleware, MiddlewareContext } from './routes.js';

type MaybePromise<T> = T | Promise<T>;

export const SETS_TENANT = Symbol('sets tenant');

/**
 * Runs the routes it wraps for the tenant that `resolve` returns the id of,
 * as `withTenant()` does, or answers 404 when it returns undefined. Check
 * there that the client may act for the tenant. `resolve` runs in the
 * injection context.
 *
 * ```ts
 * routes('/projects', {
 *   middleware: [
 *     authenticated(),
 *     tenancy(async ({ request }) =>
 *       inject(Memberships).tenantOf(principal().id, request.header('x-tenant')),
 *     ),
 *   ],
 * }, (r) => [...]);
 * ```
 */
export function tenancy(
  resolve: (context: MiddlewareContext) => MaybePromise<string | undefined>,
): Middleware {
  const middleware = documentErrors(
    async (context, next) => {
      const tenant = await resolve(context);
      if (tenant === undefined) {
        throw notFound('There is no such tenant.', { code: 'unknown_tenant' });
      }
      addLogFields({ tenant });
      return withTenant(tenant, next);
    },
    { 404: 'There is no such tenant, or the client is not one of its users.' },
  );
  return annotate(middleware, { [SETS_TENANT]: true });
}

/**
 * The part of the request's host before `domain`, such as `acme` of
 * `acme.example.com`, or undefined for another host. With
 * `http.trustProxy`, that is the host the proxy was asked for.
 *
 * ```ts
 * tenancy(({ request }) => {
 *   const name = subdomainOf(request, 'example.com');
 *   return name === undefined ? undefined : inject(Tenants).idOf(name);
 * });
 * ```
 */
export function subdomainOf(
  request: MiddlewareContext['request'],
  domain: string,
): string | undefined {
  const host = requestHost(request)?.replace(/:\d+$/, '');
  const suffix = `.${domain.toLowerCase()}`;
  const name =
    host?.endsWith(suffix) === true ? host.slice(0, -suffix.length) : '';
  return name === '' ? undefined : name;
}
