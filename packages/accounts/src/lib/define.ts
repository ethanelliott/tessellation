import { Encryption, InjectionToken } from '@tessellation/core';
import { dependsOn } from '@tessellation/core/integration';
import { Mailer } from '@tessellation/mail';
import type { z } from 'zod';

import { Accounts } from './accounts.js';
import type { UserTable } from './columns.js';
import type { AccountOptions } from './options.js';

/** Accounts to `inject()`, made by `defineAccounts()`. */
export class AccountsToken<T extends UserTable> extends InjectionToken<
  Accounts<T>
> {
  /** The other fields that signing up takes, or false when it is closed. */
  readonly signUp: z.ZodObject | false | undefined;
  /** What a new password must be. */
  readonly password: z.ZodType<string, string> | undefined;

  constructor(options: AccountOptions<T>) {
    super('Accounts', { factory: () => new Accounts(options) });
    this.signUp = options.signUp;
    this.password = options.password;
    dependsOn(
      this,
      Encryption,
      ...(options.deliver === undefined ? [Mailer] : []),
    );
  }
}

/**
 * Defines the accounts of an application, over its own table of users.
 * Inject the result for its `Accounts`, and offer them over HTTP with
 * `accountRoutes()`. Needs `provideEncryption()` for links, `provideMail()`
 * unless `deliver` is set, and `http.publicUrl`.
 *
 * ```ts
 * export const Members = defineAccounts({
 *   users,
 *   database: () => inject(Database),
 *   name: 'Harbour',
 *   signUp: z.object({ name: z.string().min(1).max(100) }),
 * });
 *
 * provideRoutes(accountRoutes(Members));
 * ```
 */
export function defineAccounts<T extends UserTable>(
  options: AccountOptions<T>,
): AccountsToken<T> {
  return new AccountsToken(options);
}
