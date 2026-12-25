import {
  type AnyTable,
  type Column,
  encrypted,
  type Insert,
  integer,
  type Row,
  type Table,
  text,
  timestamp,
} from '@tessellation/orm';

type AccountColumn<T, Null extends boolean> = Column<T, Null, Null, false>;

/** What accounts remember about a user, as `accountColumns()` returns it. */
export interface AccountColumns {
  /** Where the user gets mail, in lower case. Always one that the user confirmed. */
  email: AccountColumn<string, false>;
  /** A hash of the password, or null for a user who signs in with links. */
  passwordHash: AccountColumn<string, true>;
  signedInAt: AccountColumn<Date, true>;
  /** What the user's authenticator app shares with the application, once two-factor codes are on. */
  totpSecret: AccountColumn<string, true>;
  totpStep: AccountColumn<number, true>;
  /** Hashes of the codes for a user who lost the authenticator app. */
  recoveryCodes: AccountColumn<string, true>;
}

interface UserColumns extends AccountColumns, Record<string, Column> {
  id: Column<string, false>;
}

/** A table of users: one with `accountColumns()` and a text or uuid `id`. */
export type UserTable = Table<UserColumns>;

type Secret = 'passwordHash' | 'totpSecret' | 'totpStep' | 'recoveryCodes';

/** A row of the table of users, without what only accounts should see. */
export type User<T extends AnyTable> = Omit<Row<T>, Secret> & {
  id: string;
  email: string;
};

/** What a new user's row needs besides the account's own columns. */
export type SignUpFields<T extends AnyTable> = Omit<
  Insert<T>,
  keyof AccountColumns
>;

/**
 * The columns that accounts need, to put in your own table of users beside
 * a text or uuid `id` and your other columns.
 *
 * ```ts
 * export const users = table('users', {
 *   id: uuid().primaryKey().defaultFn(randomUUID),
 *   ...accountColumns(),
 *   name: text(),
 * });
 * ```
 */
export function accountColumns(): AccountColumns {
  return {
    email: text().unique(),
    passwordHash: text().nullable(),
    signedInAt: timestamp().nullable(),
    totpSecret: encrypted({ purpose: 'accounts.totp_secret' }).nullable(),
    totpStep: integer().nullable(),
    recoveryCodes: text().nullable(),
  };
}

type AccountRow = { [K in keyof AccountColumns]: AccountColumns[K] } & {
  id: Column<string, false, false, true>;
};

export type AccountTable = Table<AccountRow>;

export type Account = Row<AccountTable>;
