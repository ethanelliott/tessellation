import type { Flags } from '@tessellation/core';

import { documentErrors } from './documented-errors.js';
import { notFound } from './errors.js';
import type { Middleware } from './routes.js';

/**
 * Answers 404 while a flag is off for the signed-in user, as if there were
 * no such route. `id` chooses who to ask for instead, such as a tenant.
 *
 * ```ts
 * r.post('/checkout', { middleware: [requireFlag(flags, 'newCheckout')], handler });
 * ```
 */
export function requireFlag<Name extends string>(
  flags: Flags<Name>,
  name: NoInfer<Name>,
  id?: () => string,
): Middleware {
  return documentErrors(
    (_context, next) => {
      if (!flags.isOn(name, id?.())) {
        throw notFound();
      }
      return next();
    },
    { 404: 'The feature is not available to this client.' },
  );
}
