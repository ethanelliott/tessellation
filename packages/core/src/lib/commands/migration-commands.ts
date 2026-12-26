import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import type {
  CommandContext,
  CommandOptions,
  RegisteredCommand,
} from './commands.js';

interface MigrationState {
  readonly name: string;
  readonly state: string;
  readonly appliedAt?: Date;
}

export interface MigratedDatabase {
  readonly name: string;
  readonly hasMigrations: boolean;
  migrationStatus: () => Promise<readonly MigrationState[]>;
  rollback: (steps: number) => Promise<readonly string[]>;
}

interface ProvidedDatabase {
  readonly name: string;
  readonly open: () => MigratedDatabase;
}

export const MIGRATED_DATABASES = new InjectionToken<ProvidedDatabase[]>(
  'MIGRATED_DATABASES',
);

export function provideMigratedDatabase(
  name: string,
  open: () => MigratedDatabase,
): Provider {
  return provide(MIGRATED_DATABASES, { useValue: { name, open }, multi: true });
}

const database = {
  type: 'string',
  description: 'The config section of the database, when there are several',
} as const;

const migrationsCommand: RegisteredCommand = {
  name: 'migrations',
  description: 'Lists the migrations and whether each is applied',
  options: { database },
  start: false,
  run: async ({ values }) => {
    for (const one of databasesWithMigrations(values)) {
      const states = await one.migrationStatus();
      print([one.name, ...(states.length === 0 ? NONE : states.map(line))]);
    }
  },
};

const rollbackCommand: RegisteredCommand = {
  name: 'rollback',
  description: 'Undoes the last migrations applied, with their down steps',
  options: {
    database,
    steps: {
      type: 'string',
      default: '1',
      description: 'How many migrations to undo',
    },
  },
  start: false,
  run: async ({ values }) => {
    const steps = stepsOf(values);
    const databases = databasesWithMigrations(values);
    if (databases.length > 1) {
      throw new Error(
        `Say which database to roll back with --database: ${namesOf(databases)}.`,
      );
    }
    const [one] = databases;
    const undone = await one.rollback(steps);
    print(
      undone.length === 0
        ? [`No migration is applied to ${one.name}.`]
        : undone.map((name) => `Rolled back ${name}`),
    );
  },
};

const NONE = ['  no migrations'];

export const MIGRATION_COMMANDS: readonly RegisteredCommand[] = [
  migrationsCommand,
  rollbackCommand,
];

type Values = CommandContext<CommandOptions>['values'];

function databasesWithMigrations(values: Values): MigratedDatabase[] {
  const provided = inject(MIGRATED_DATABASES);
  const name = values['database'];
  const named = provided.filter(
    (one) => name === undefined || one.name === name,
  );
  if (named.length === 0) {
    throw new Error(
      `There is no database "${String(name)}", only ${namesOf(provided)}.`,
    );
  }
  const found = named
    .map(({ open }) => open())
    .filter(({ hasMigrations }) => hasMigrations);
  if (found.length === 0) {
    throw new Error(`There are no migrations for ${namesOf(named)}.`);
  }
  return found;
}

function stepsOf(values: Values): number {
  const given = String(values['steps']);
  const steps = Number(given);
  if (!Number.isInteger(steps) || steps < 1) {
    throw new Error(
      `--steps has to be a whole number of 1 or more, not "${given}".`,
    );
  }
  return steps;
}

function namesOf(databases: readonly { readonly name: string }[]): string {
  return databases.map(({ name }) => name).join(', ');
}

function line({ name, state, appliedAt }: MigrationState): string {
  const when = appliedAt === undefined ? '' : `  ${appliedAt.toISOString()}`;
  return `  ${state.padEnd(7)}  ${name}${when}`;
}

function print(lines: readonly string[]): void {
  process.stdout.write(`${lines.join('\n')}\n`);
}
