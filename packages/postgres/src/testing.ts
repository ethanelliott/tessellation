import { startPglite } from './lib/pglite.js';

/** An extension of PGlite, as its packages export it. */
export interface TestExtension {
  readonly name: string;
  readonly setup: (...given: never[]) => Promise<unknown>;
}

/** How `testDatabase()` makes its database. */
export interface TestDatabaseOptions {
  /**
   * Extensions of PGlite for `create extension`, such as `{ citext }` from
   * `@electric-sql/pglite/contrib/citext`. `vector` is there when
   * `@electric-sql/pglite-pgvector` is installed.
   */
  extensions?: Readonly<Record<string, TestExtension>>;
}

/** An empty PostgreSQL database for tests, in this process. */
export interface TestDatabase extends AsyncDisposable {
  /** Its address, for a client of your own. */
  readonly url: string;
  /**
   * Settings for the `postgres` section of the test application's config: one
   * connection, and `checkSchema: 'fail'`, so a table without a migration
   * fails the test.
   */
  readonly settings: {
    readonly url: string;
    readonly max: number;
    readonly checkSchema: 'fail';
  };
  /** Runs SQL statements, separated by `;`, such as to add or remove rows between tests. */
  exec: (sql: string) => Promise<void>;
}

/**
 * Starts an empty PostgreSQL database in this process, with
 * [PGlite](https://pglite.dev), and stops it when it is disposed of. Needs
 * `@electric-sql/pglite` and `@electric-sql/pglite-socket` as dev
 * dependencies.
 *
 * It takes a second or two to start, and longer on a busy CI server. Start one
 * for a whole file, and give the hook that does it a longer timeout.
 *
 * ```ts
 * await using database = await testDatabase();
 * await using app = await createTestApplication({
 *   providers: appProviders(),
 *   config: { postgres: { ...database.settings, migrations: 'migrations' } },
 * });
 * ```
 */
export async function testDatabase({
  extensions,
}: TestDatabaseOptions = {}): Promise<TestDatabase> {
  const { url, exec, ...server } = await startPglite(
    'testDatabase() needs PGlite: install @electric-sql/pglite and @electric-sql/pglite-socket as dev dependencies.',
    extensions,
  );
  return {
    ...server,
    url,
    settings: { url, max: 1, checkSchema: 'fail' },
    exec: async (sql) => {
      await exec(sql);
    },
  };
}
