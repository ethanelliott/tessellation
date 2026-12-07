import type { Logger } from '@tessellation/core';
import {
  type AnyTable,
  describeChange,
  type SchemaChange,
} from '@tessellation/orm';

export type SchemaCheck = 'off' | 'warn' | 'fail';

interface Introspectable {
  schemaChanges: (tables: readonly AnyTable[]) => Promise<SchemaChange[]>;
}

export async function checkSchema(
  database: Introspectable,
  tables: readonly AnyTable[],
  options: {
    readonly mode: SchemaCheck;
    readonly log: Logger;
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
