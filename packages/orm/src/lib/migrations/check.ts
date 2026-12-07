import { describeChange, type SchemaChange } from '../schema/diff.js';
import type { AnyTable } from '../table.js';
import type { MigrationLog } from './migrator.js';

/** What to do when the database differs from the table definitions. */
export type SchemaCheck = 'off' | 'warn' | 'fail';

interface Introspectable {
  schemaChanges: (tables: readonly AnyTable[]) => Promise<SchemaChange[]>;
}

/**
 * Compares the database with `tables`, then logs each difference (`warn`),
 * throws (`fail`) or does nothing (`off`).
 */
export async function checkSchema(
  database: Introspectable,
  tables: readonly AnyTable[],
  options: {
    readonly mode: SchemaCheck;
    readonly log: MigrationLog;
    readonly program: string;
  },
): Promise<void> {
  if (options.mode === 'off' || tables.length === 0) {
    return;
  }
  const differences = (await database.schemaChanges(tables)).map(
    describeChange,
  );
  if (differences.length === 0) {
    return;
  }
  if (options.mode === 'fail') {
    throw new Error(
      `The database does not match the table definitions: ${differences.join('; ')}. Generate a migration with ${options.program} generate <name>.`,
    );
  }
  for (const difference of differences) {
    options.log.warn('The database does not match the table definitions', {
      difference,
    });
  }
}
