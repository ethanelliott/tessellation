import { notFound } from '@tessellation/http';
import type { AnyTable, Repository, SqlQuery, Update } from '@tessellation/orm';

import type { Account, AccountTable } from './columns.js';

/** The `Database` of a database package. */
export interface AccountDatabase {
  from: <T extends AnyTable>(table: T) => Repository<T, SqlQuery>;
}

type Insertable = Parameters<Repository<AccountTable>['insert']>[0];

export class AccountStore {
  private readonly table: AccountTable;

  constructor(
    table: AnyTable,
    private readonly database: () => AccountDatabase,
  ) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- defineAccounts() only takes tables that have these columns.
    this.table = table as AccountTable;
  }

  async byId(id: string): Promise<Account | undefined> {
    return this.rows().findOne({ where: { id } });
  }

  async byEmail(email: string): Promise<Account | undefined> {
    return this.rows().findOne({ where: { email: normalized(email) } });
  }

  async add(values: Partial<Account>): Promise<Account | undefined> {
    const added = await this.rows().insertOrIgnore(
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the type of the sign-up fields makes the caller give every column without a default.
      [values as Insertable],
      { conflict: ['email'] },
    );
    return added.at(0);
  }

  async change(
    account: Account,
    values: Update<AccountTable>,
    unlessChanged: readonly (
      'email' | 'passwordHash' | 'recoveryCodes' | 'signedInAt' | 'totpStep'
    )[] = [],
  ): Promise<Account | undefined> {
    const same = Object.fromEntries(
      unlessChanged.map((key) => [key, account[key]]),
    );
    const changed = await this.rows().update(
      { ...same, id: account.id },
      values,
    );
    return changed.at(0);
  }

  async existing(id: string): Promise<Account> {
    return found(await this.byId(id));
  }

  async set(id: string, values: Update<AccountTable>): Promise<Account> {
    return found((await this.rows().update({ id }, values)).at(0));
  }

  private rows(): Repository<AccountTable, SqlQuery> {
    return this.database().from(this.table);
  }
}

function found(account: Account | undefined): Account {
  if (account === undefined) {
    throw notFound('There is no such user.');
  }
  return account;
}

export function normalized(email: string): string {
  return email.trim().normalize('NFC').toLowerCase();
}
