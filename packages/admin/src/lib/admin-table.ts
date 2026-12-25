import type { AnyTable, Row, Update } from '@tessellation/orm';

type KeyOf<T extends AnyTable> = keyof Row<T> & string;

/** How the admin site shows a table. */
export interface AdminTableOptions<T extends AnyTable> {
  /** What to call the table. Defaults to its name in the database: `order_items` becomes "Order items". */
  label?: string;
  /**
   * What to call a row, in lists, links and headings. Defaults to its `name`,
   * `title`, `label`, `email`, `subject` or `slug`, or else its key. Lists and
   * links leave out the row's `bytes()` and `vector()` columns.
   */
  title?: (row: Row<T>) => string;
  /** The columns of the list. Defaults to the first eight. */
  list?: readonly KeyOf<T>[];
  /** Columns the site never shows, besides those whose name says that they hold a password, a secret, a token or a hash. */
  hide?: readonly KeyOf<T>[];
  /** Columns to show although their name says that they are secret. */
  show?: readonly KeyOf<T>[];
  /** Columns that can be seen and not changed, or `true` for all of them. */
  readOnly?: true | readonly KeyOf<T>[];
  /** The columns the search looks in. Defaults to those with text. The key is always found. */
  search?: readonly KeyOf<T>[];
  /** Set to false to allow no new rows. */
  create?: boolean;
  /** Set to false to allow no rows to be deleted. */
  delete?: boolean;
  /**
   * Checks or changes what is about to be written, in the same transaction.
   * `row` is undefined for a new row. An `HttpError` it throws, such as
   * `unprocessable('...')`, is shown on the form.
   */
  beforeSave?: (
    values: Update<T>,
    row: Row<T> | undefined,
  ) => Update<T> | Promise<Update<T>>;
  /** Buttons on the page of a row, by what they say. */
  actions?: Readonly<Record<string, (row: Row<T>) => unknown>>;
}

/** A table with options for the admin site, made by `adminTable()`. */
export interface AdminTable {
  readonly table: AnyTable;
  readonly options: AdminTableOptions<AnyTable>;
}

/**
 * A table for `adminRoutes()`, with how to show it.
 *
 * ```ts
 * adminTable(users, {
 *   label: 'Customers',
 *   list: ['email', 'name', 'createdAt'],
 *   readOnly: ['email'],
 *   delete: false,
 *   actions: {
 *     'Sign out everywhere': ({ id }) => signOutEverywhere(id),
 *   },
 * });
 * ```
 */
export function adminTable<T extends AnyTable>(
  table: T,
  options: AdminTableOptions<T> = {},
): AdminTable {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the site only calls these with rows of this table.
  return { table, options: options as AdminTableOptions<AnyTable> };
}
