import {
  addLogFields,
  inject,
  provide,
  type Provider,
  withActor,
} from '@tessellation/core';

import { annotate } from '../annotate.js';
import { documentErrors } from '../documented-errors.js';
import { forbidden } from '../errors.js';
import { provideHttpMiddleware } from '../provide-routes.js';
import type { Reply } from '../reply.js';
import { MiddlewareContextImpl } from '../request-scope.js';
import type { Middleware, MiddlewareContext } from '../routes.js';
import {
  AUTH_STRATEGIES,
  type AuthStrategy,
  CurrentPrincipal,
  type Principal,
  principal,
} from './strategy.js';

export const SECURED = Symbol('secured');
export const VERIFIES_SENDER = Symbol('verifies sender');
export const IDENTIFIES = Symbol('identifies');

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
    provideHttpMiddleware(annotate(authenticate, { [IDENTIFIES]: true })),
  ];
}

const authenticate: Middleware = (context, next) => {
  const strategies = inject(AUTH_STRATEGIES);
  const identified = async (): Promise<Reply> => {
    const found = await identify(strategies, context);
    if (found === undefined) {
      return next();
    }
    addLogFields({ principal: found.id });
    return withActor({ id: found.id, kind: found.strategy }, () =>
      CurrentPrincipal.run(found, next),
    );
  };
  const wrapped = strategies.reduceRight<() => Promise<Reply>>(
    (inner, { middleware }) =>
      middleware === undefined ? inner : async () => middleware(context, inner),
    identified,
  );
  return wrapped();
};

async function identify(
  strategies: readonly AuthStrategy[],
  context: MiddlewareContext,
): Promise<Principal | undefined> {
  for (const strategy of strategies) {
    let found = strategy.authenticate(context.request);
    if (found instanceof Promise) {
      found = await found;
    }
    if (found !== undefined) {
      checkAccepted(strategy, context);
      return found;
    }
  }
  return undefined;
}

function checkAccepted(
  { name, optIn }: AuthStrategy,
  context: MiddlewareContext,
): void {
  if (optIn !== true) {
    return;
  }
  const accepted =
    context instanceof MiddlewareContextImpl &&
    context.compiledRoute.docs.accepts.has(name);
  if (!accepted) {
    throw forbidden('This route does not take these credentials.', {
      code: 'credentials_not_accepted',
    });
  }
}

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
      principal();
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
      if (!(await check(principal()))) {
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
