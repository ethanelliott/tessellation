import type { QueryDialect } from './dialect.js';
import { Repository } from './repository.js';
import { atMostOne } from './rows.js';
import type { SqlQuery } from './sql.js';
import type { AnyTable } from './table.js';
import type { TestTransaction } from './testing.js';

/** What a database package keeps for each open transaction or savepoint. */
export interface TransactionState {
  /** Savepoints made so far in the outermost transaction, to name the next. */
  readonly savepoints: { count: number };
  /** Settles when the savepoint before the next one ends. */
  lock: Promise<void>;
  /** Set once the transaction or savepoint has ended. */
  done: boolean;
}

/** Where the transaction the running code belongs to is kept: an `AsyncContext` from `@tessellation/core`. */
export interface TransactionSlot<T> {
  get: () => T | undefined;
  run: <R>(value: T, fn: () => R) => R;
}

/** A query's rows and row count, as `SqlDatabase.query()` returns them. */
export interface SqlResult<Row> {
  readonly rows: Row[];
  readonly rowCount: number;
}

/** The statements that open, release and roll back a savepoint. */
export type SavepointStep = 'savepoint' | 'release' | 'rollback';

/** The error for a query made after its transaction ended. */
export function transactionEnded(): Error {
  return new Error(
    'This query belongs to a transaction that has already ended. Await all work inside transaction() before it returns.',
  );
}

/**
 * What every SQL database package shares: the `many()`, `one()`,
 * `first()` and `value()` helpers, `from()` for the ORM, and savepoints for
 * nested transactions. A package implements `query()`, how a nested
 * transaction is kept, and each savepoint step.
 */
export abstract class SqlDatabase<T extends TransactionState> {
  /** The transaction `testTransaction()` opened, while it is open. */
  protected pinned: T | undefined;

  protected constructor(
    /** Where the running code's transaction is kept. */
    protected readonly transactions: TransactionSlot<T>,
    private readonly dialect: QueryDialect<SqlQuery>,
  ) {}

  /** Runs a query and returns its rows and row count. */
  abstract query<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<SqlResult<Row>>;

  /** Whether the running code is in a transaction, so that its queries join one. */
  get inTransaction(): boolean {
    return this.ambient() !== undefined;
  }

  /** All rows. */
  async many<Row = Record<string, unknown>>(query: SqlQuery): Promise<Row[]> {
    return (await this.query<Row>(query)).rows;
  }

  /** The only row, or undefined when there is none. Throws when the query returns more than one row. */
  async one<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<Row | undefined> {
    return atMostOne((await this.query<Row>(query)).rows);
  }

  /** The first row, or undefined: for a query that may return several rows when one will do. */
  async first<Row = Record<string, unknown>>(
    query: SqlQuery,
  ): Promise<Row | undefined> {
    return (await this.query<Row>(query)).rows[0];
  }

  /** The first column of the only row, or undefined. Throws when the query returns more than one row. */
  async value<V = unknown>(query: SqlQuery): Promise<V | undefined> {
    const row = await this.one(query);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller names the column type, as with query().
    return row === undefined ? undefined : (Object.values(row)[0] as V);
  }

  /**
   * Typed queries on a `table()` from `@tessellation/orm`.
   *
   * ```ts
   * await db.from(recipes).find({ where: { authorId }, with: { author: true } });
   * ```
   */
  from<U extends AnyTable>(table: U): Repository<U, SqlQuery> {
    return new Repository(table, this.dialect, this);
  }

  /**
   * Opens a transaction that every query joins until `rollback()`, which
   * undoes them all: for tests that share a database. `transaction()` calls
   * inside become savepoints.
   *
   * ```ts
   * let test: TestTransaction;
   * beforeEach(async () => (test = await db.testTransaction()));
   * afterEach(() => test.rollback());
   * ```
   */
  async testTransaction(): Promise<TestTransaction> {
    if (this.ambient() !== undefined) {
      throw new Error('A test transaction is already open.');
    }
    const transaction = await this.beginTest();
    this.pinned = transaction;
    const rollback = async (): Promise<void> => {
      if (transaction.done) {
        return;
      }
      await transaction.lock;
      transaction.done = true;
      this.pinned = undefined;
      await this.rollbackTest(transaction);
    };
    return { rollback, [Symbol.asyncDispose]: rollback };
  }

  /** The transaction the running code belongs to, else the open test transaction. */
  protected ambient(): T | undefined {
    return this.transactions.get() ?? this.pinned;
  }

  /** Begins the transaction `testTransaction()` keeps open. */
  protected abstract beginTest(): Promise<T>;

  /** Rolls back and releases what `beginTest()` began. */
  protected abstract rollbackTest(transaction: T): Promise<void>;

  /** The state of a savepoint inside `outer`. */
  protected abstract nested(outer: T): T;

  /** Runs one savepoint statement, such as `savepoint "sp_1"`. */
  protected abstract savepointStep(
    step: SavepointStep,
    name: SqlQuery,
  ): Promise<void>;

  /**
   * Runs `fn` in a savepoint of `outer`, released if it resolves and rolled
   * back if it throws. Savepoints of one transaction run one at a time.
   */
  protected async savepoint<R>(outer: T, fn: () => Promise<R>): Promise<R> {
    if (outer.done) {
      throw transactionEnded();
    }
    const previous = outer.lock;
    const turn: PromiseWithResolvers<void> = Promise.withResolvers();
    outer.lock = turn.promise;
    await previous;

    const inner = this.nested(outer);
    try {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- another savepoint may have ended the transaction while this one waited.
      if (outer.done) {
        throw transactionEnded();
      }
      const name = this.dialect.sql.identifier(
        `sp_${(outer.savepoints.count += 1)}`,
      );
      return await this.transactions.run(inner, async () => {
        await this.savepointStep('savepoint', name);
        try {
          const result = await fn();
          await this.savepointStep('release', name);
          return result;
        } catch (error) {
          await this.savepointStep('rollback', name);
          throw error;
        }
      });
    } finally {
      inner.done = true;
      turn.resolve();
    }
  }
}
