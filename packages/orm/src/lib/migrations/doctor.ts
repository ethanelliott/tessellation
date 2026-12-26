import { describeChange, type SchemaChange } from '../schema/diff.js';
import type { AnyTable } from '../table.js';
import type { SchemaCheck } from './check.js';
import type { MigrationStatus } from './migrator.js';

export interface DatabaseFinding {
  readonly level: 'advice' | 'problem';
  readonly message: string;
  readonly fix?: string;
}

interface Inspected {
  readonly name: string;
  readonly schemaCheck: SchemaCheck;
  migrationStatus: () => Promise<MigrationStatus[]>;
  schemaChanges: (tables: readonly AnyTable[]) => Promise<SchemaChange[]>;
}

/**
 * What `tessellation doctor` says about a database: the migrations that
 * starting would apply or refuse, and how the tables differ from their
 * definitions. Changes nothing.
 */
export async function examineDatabase(
  database: Inspected,
  options: {
    readonly tables: readonly AnyTable[];
    /** Whether the database has a directory of migrations. */
    readonly migrates: boolean;
    /** The command that generates migrations. */
    readonly program: string;
  },
): Promise<DatabaseFinding[]> {
  const status = options.migrates ? await database.migrationStatus() : [];
  const findings = migrationFindings(database.name, status);
  if (status.some(({ state }) => state === 'pending')) {
    return findings;
  }
  const changes = await database.schemaChanges(options.tables);
  return [
    ...findings,
    ...changes.map((change): DatabaseFinding => ({
      level: database.schemaCheck === 'fail' ? 'problem' : 'advice',
      message: `The database ${database.name} differs from the table definitions: ${describeChange(change)}`,
      fix: `Generate a migration with ${options.program} generate <name>.`,
    })),
  ];
}

export function migrationFindings(
  database: string,
  status: readonly MigrationStatus[],
): DatabaseFinding[] {
  const named = (state: MigrationStatus['state']): string =>
    status
      .filter((migration) => migration.state === state)
      .map(({ name }) => name)
      .join(', ');
  const [changed, pending, missing] = [
    named('changed'),
    named('pending'),
    named('missing'),
  ];
  const findings: DatabaseFinding[] = [];
  if (changed !== '') {
    findings.push({
      level: 'problem',
      message: `Migrations of ${database} changed after they were applied, so the application will not start: ${changed}.`,
      fix: 'Undo the change, and add a new migration instead.',
    });
  }
  if (pending !== '') {
    findings.push({
      level: 'advice',
      message: `Starting the application will change ${database} with these migrations: ${pending}.`,
    });
  }
  if (missing !== '') {
    findings.push({
      level: 'advice',
      message: `Migrations applied to ${database} are not in this version of the application: ${missing}.`,
      fix: 'Check that this is the version you meant to deploy.',
    });
  }
  return findings;
}
