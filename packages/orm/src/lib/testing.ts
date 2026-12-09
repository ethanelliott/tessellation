import type { AnyTable, Insert, Row } from './table.js';

/** A transaction opened by a database's `testTransaction()`. */
export interface TestTransaction extends AsyncDisposable {
  /** Undoes every query run since it opened, and closes it. */
  rollback: () => Promise<void>;
}

/** Where a factory inserts rows: a database package's `Database`. */
export interface FactoryTarget {
  from: <T extends AnyTable>(
    table: T,
  ) => { insertMany: (values: readonly Insert<T>[]) => Promise<Row<T>[]> };
}

type Overrides<T extends AnyTable> =
  Partial<Insert<T>> | ((sequence: number) => Partial<Insert<T>>);

/** Builds rows for a table from defaults, for tests and seed data. Make one with `factory()`. */
export class Factory<T extends AnyTable> {
  private sequence = 0;

  constructor(
    readonly table: T,
    private readonly defaults: (sequence: number) => Insert<T>,
  ) {}

  /** Values for one row, without inserting it: the defaults, then `overrides`. */
  build(overrides: Overrides<T> = {}): Insert<T> {
    this.sequence += 1;
    const extra =
      typeof overrides === 'function' ? overrides(this.sequence) : overrides;
    return { ...this.defaults(this.sequence), ...extra };
  }

  /** Values for `count` rows; a function for `overrides` gets each row's sequence number. */
  buildMany(count: number, overrides: Overrides<T> = {}): Insert<T>[] {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new TypeError(
        `buildMany() needs a whole number of rows, not ${count}.`,
      );
    }
    return Array.from({ length: count }, () => this.build(overrides));
  }

  /** Inserts one row into `db` and returns it as stored. */
  async create(
    db: FactoryTarget,
    overrides: Overrides<T> = {},
  ): Promise<Row<T>> {
    const row = (
      await db.from(this.table).insertMany([this.build(overrides)])
    ).at(0);
    if (row === undefined) {
      throw new Error('The factory insert returned no row.');
    }
    return row;
  }

  /** Inserts `count` rows into `db` and returns them as stored, in order. */
  async createMany(
    db: FactoryTarget,
    count: number,
    overrides: Overrides<T> = {},
  ): Promise<Row<T>[]> {
    return db.from(this.table).insertMany(this.buildMany(count, overrides));
  }
}

/**
 * A factory for a table's rows. `defaults` gets a sequence number, counting
 * from 1, to keep unique columns unique.
 *
 * ```ts
 * const users = factory(userTable, (n) => ({ email: `user${n}@example.com`, name: `User ${n}` }));
 * const ada = await users.create(db, { name: 'Ada' });
 * await recipes.createMany(db, 3, { authorId: ada.id });
 * ```
 */
export function factory<T extends AnyTable>(
  table: T,
  defaults: (sequence: number) => Insert<T>,
): Factory<T> {
  return new Factory(table, defaults);
}
