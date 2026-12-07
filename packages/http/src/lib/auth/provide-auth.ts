import {
  addLogFields,
  inject,
  provide,
  type Provider,
} from '@tessellation/core';

import { annotate } from '../annotate.js';
import { documentErrors } from '../documented-errors.js';
import { forbidden } from '../errors.js';
import type { Middleware } from '../routes.js';
import { provideHttpMiddleware } from '../server.js';
import {
  AUTH_STRATEGIES,
  type AuthStrategy,
  CurrentPrincipal,
  type Principal,
  requirePrincipal,
} from './strategy.js';

export const SECURED = Symbol('secured');

/**
 * Authenticates every request with the first strategy that recognizes its
 * credentials. Unauthenticated requests continue anonymously.
 *
 * ```ts
 * provideAuth(
 *   () => apiKeyAuth({ keys: inject(AuthConfig).apiKeys }),
 *   () => jwtAuth({ jwksUrl: inject(AuthConfig).jwksUrl }),
 * )
 * ```
 */
export function provideAuth(
  ...strategies: (AuthStrategy | (() => AuthStrategy))[]
): Provider[] {
  return [
    ...strategies.map((strategy) =>
      typeof strategy === 'function'
        ? provide(AUTH_STRATEGIES, { useFactory: strategy, multi: true })
        : provide(AUTH_STRATEGIES, { useValue: strategy, multi: true }),
    ),
    provideHttpMiddleware(authenticate),
  ];
}

const authenticate: Middleware = async (context, next) => {
  const strategies = inject(AUTH_STRATEGIES);
  for (const strategy of strategies) {
    let found = strategy.authenticate(context.request);
    if (found instanceof Promise) {
      found = await found;
    }
    if (found !== undefined) {
      addLogFields({ principal: found.id });
      return CurrentPrincipal.run(found, next);
    }
  }
  return next();
};

function secured(middleware: Middleware): Middleware {
  return annotate(middleware, { [SECURED]: true });
}

const UNAUTHENTICATED = {
  401: 'Authentication is required: the request has no valid credentials.',
};

/** Rejects unauthenticated requests with 401. */
export function authenticated(): Middleware {
  return documentErrors(
    secured((_context, next) => {
      requirePrincipal();
      return next();
    }),
    UNAUTHENTICATED,
  );
}

/** Rejects requests whose principal lacks any of `roles` with 401 or 403. */
export function requireRoles(...roles: string[]): Middleware {
  return authorize(
    (current) => roles.every((role) => current.roles.includes(role)),
    `This requires the role${roles.length === 1 ? '' : 's'} ${roles.join(', ')}.`,
  );
}

/** Rejects requests whose principal fails `check` with 401 or 403. */
export function authorize(
  check: (principal: Principal) => boolean | Promise<boolean>,
  message = 'You are not allowed to do this.',
): Middleware {
  return documentErrors(
    secured(async (_context, next) => {
      if (!(await check(requirePrincipal()))) {
        throw forbidden(message);
      }
      return next();
    }),
    {
      ...UNAUTHENTICATED,
      403: 'The client is authenticated but not allowed to do this.',
    },
  );
}
