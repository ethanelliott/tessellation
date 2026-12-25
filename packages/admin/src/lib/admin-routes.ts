import {
  csrf,
  type Middleware,
  principal,
  redirect,
  type RouteBuilder,
  type RouteNode,
  routes,
  type RouteTree,
} from '@tessellation/http';
import type { AnyTable } from '@tessellation/orm';
import { isTable } from '@tessellation/orm/dialect';
import { z } from 'zod';

import { type AdminTable, adminTable } from './admin-table.js';
import {
  act,
  baseOf,
  create,
  newPage,
  pageOf,
  remove,
  restore,
  save,
} from './handlers.js';
import { tableLink } from './layout.js';
import { listPage } from './list-page.js';
import { rowPage } from './row-page.js';
import { type AdminDatabase, Site } from './site.js';

export interface AdminOptions {
  /** The tables to show, in this order: a `table()`, or an `adminTable()` with options. */
  tables: readonly (AnyTable | AdminTable)[];
  /** The database they are in, such as `() => inject(Database)`. */
  database: () => AdminDatabase;
  /** Who may use the site, such as `[requireRoles('admin')]`. It shows and changes everything in the tables. */
  middleware: readonly [Middleware, ...Middleware[]];
  /** Where browsers are sent to sign in, with the page they asked for as `?next=`. Without it they get a 401. */
  signInPage?: string;
  /** The name of the site. Defaults to the application's. */
  name?: string;
}

const FormBody = z.record(z.string(), z.string());

/**
 * An admin site: pages to search, add, change and delete the rows of your
 * tables, made from their columns and relations. Each change goes to the
 * `audit()` log.
 *
 * ```ts
 * provideRoutes(
 *   adminRoutes('/admin', {
 *     tables: [orders, adminTable(users, { readOnly: ['email'] })],
 *     database: () => inject(Database),
 *     middleware: [requireRoles('admin')],
 *   }),
 * );
 * ```
 */
export function adminRoutes(path: string, options: AdminOptions): RouteTree {
  const { middleware, signInPage } = options;
  const tables = options.tables.map((table) =>
    isTable(table) ? adminTable(table) : table,
  );
  const site = new Site(options.name, tables, options.database);
  const guards = [
    csrf(),
    ...(signInPage === undefined ? [] : [signInFirst(signInPage)]),
    ...middleware,
  ];
  return routes(path, { hidden: true, middleware: guards }, (r) => [
    r.get('/', {
      handler: ({ request }) =>
        redirect(tableLink(baseOf(request, 0), site.views[0]), 303),
    }),
    r.get('/:table', {
      handler: (context) => listPage(pageOf(site, context, 1), context.query),
    }),
    r.get('/:table/new', {
      handler: (context) => newPage(pageOf(site, context, 2)),
    }),
    r.post('/:table/new', {
      accepts: ['form'],
      body: FormBody,
      handler: (context) => create(pageOf(site, context, 2), context.body),
    }),
    ...rowRoutes(site, r),
  ]);
}

function rowRoutes(site: Site, r: RouteBuilder<unknown>): RouteNode[] {
  return [
    r.get('/:table/rows/:key', {
      query: z.object({ done: z.string().optional() }),
      handler: async (context) => {
        const page = pageOf(site, context, 3);
        const row = await site.row(page.view, context.params.key);
        return rowPage(page, row, context.query);
      },
    }),
    r.post('/:table/rows/:key', {
      accepts: ['form'],
      body: FormBody,
      handler: (context) => save(site, context, context.body),
    }),
    r.post('/:table/rows/:key/delete', {
      handler: (context) => remove(site, context),
    }),
    r.post('/:table/rows/:key/restore', {
      handler: (context) => restore(site, context),
    }),
    r.post('/:table/rows/:key/action', {
      accepts: ['form'],
      body: z.object({ action: z.string() }),
      handler: (context) => act(site, context, context.body.action),
    }),
  ];
}

function signInFirst(signInPage: string): Middleware {
  return ({ request }, next) => {
    if (principal({ optional: true }) !== undefined) {
      return next();
    }
    const { method, path, queryString } = request;
    const query = queryString === '' ? '' : `?${queryString}`;
    const asked = method === 'GET' ? `${path}${query}` : '';
    const separator = signInPage.includes('?') ? '&' : '?';
    return redirect(
      `${signInPage}${separator}next=${encodeURIComponent(asked)}`,
      303,
    );
  };
}
