import { InjectionToken } from '@tessellation/core';

import type { RouteTree } from './routes.js';

export interface SeparateRoutes {
  readonly name: string;
  readonly path: string;
  readonly tree: RouteTree;
  readonly globalMiddleware?: boolean;
}

export const SEPARATE_ROUTES = new InjectionToken<
  (SeparateRoutes | undefined)[]
>('SEPARATE_ROUTES');

export const UNLOGGED = Symbol('unlogged');
