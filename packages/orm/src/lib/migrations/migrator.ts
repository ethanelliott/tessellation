import {
  type Migration,
  type MigrationContext,
  readMigrations,
  type Step,
} from './files.js';

/** Where a `Migrator` reports progress; a Tessellation `Logger` fits. */
export interface MigrationLog {
  info: (message: string, fields?: Record<string, unknown>) => void;
  warn: (message: string, fields?: Record<string, unknown>) => void;
}

/** A row of the `tessellation_migrations` table. */
export interface AppliedMigration {
  readonly checksum: string;
  readonly appliedAt: Date;
}

export interface MigrationStatus {
  name: string;
  /** `changed`: differs from what was applied. `missing`: applied but no longer in the directory. */
  state: 'applied' | 'pending' | 'changed' | 'missing';
  appliedAt?: Date;
}

/** How a database keeps track of its migrations, for a `Migrator`. */
export interface MigrationStore {
  /** Runs `work` holding the migration lock, with the migrations table in place. */
  locked: <R>(work: () => Promise<R>) => Promise<R>;
  /** The applied migrations by name; none when the table does not exist yet. */
  applied: () => Promise<Map<string, AppliedMigration>>;
  /** Runs `work`, in a transaction when `transactional`. */
  run: <R>(
    transactional: boolean,
    work: (db: MigrationContext) => Promise<R>,
  ) => Promise<R>;
  record: (migration: Migration) => Promise<void>;
  forget: (name: string) => Promise<void>;
}

type Rollbackable = Migration & { readonly down: Step };

/**
 * Applies, rolls back and reports on the migrations in a directory, the same
 * way on every database: checksums, locking through the store, and
 * transactions unless a migration opts out.
 */
export class Migrator {
  constructor(
    private readonly store: MigrationStore,
    private readonly log: MigrationLog,
  ) {}

  async migrate(directory: string): Promise<string[]> {
    const migrations = await readMigrations(directory);
    return this.store.locked(async () => {
      this.verifyApplied(migrations, await this.store.applied());
      const applied: string[] = [];
      for (const migration of migrations) {
        if (await this.apply(migration)) {
          applied.push(migration.name);
          this.log.info('Applied migration', {
            migration: migration.name,
            transactional: migration.transactional,
          });
        }
      }
      return applied;
    });
  }

  async rollback(directory: string, steps: number): Promise<string[]> {
    if (!Number.isInteger(steps) || steps < 1) {
      throw new TypeError(
        `rollback() needs steps to be a whole number of 1 or more, not ${steps}.`,
      );
    }
    const migrations = new Map(
      (await readMigrations(directory)).map((migration) => [
        migration.name,
        migration,
      ]),
    );
    return this.store.locked(async () => {
      const done = await this.store.applied();
      const latest = [...done.keys()].sort().reverse().slice(0, steps);
      const undone: string[] = [];
      for (const name of latest) {
        await this.undo(
          rollbackable(name, migrations.get(name), done.get(name)?.checksum),
        );
        undone.push(name);
        this.log.info('Rolled back migration', { migration: name });
      }
      return undone;
    });
  }

  /** The state of each migration in `directory`, without applying any. */
  async status(directory: string): Promise<MigrationStatus[]> {
    const migrations = await readMigrations(directory);
    const done = await this.store.applied();
    const names = new Set(migrations.map((migration) => migration.name));
    const status = migrations.map((migration) =>
      migrationState(migration, done.get(migration.name)),
    );
    for (const [name, applied] of done) {
      if (!names.has(name)) {
        status.push({ name, state: 'missing', appliedAt: applied.appliedAt });
      }
    }
    return status.sort((a, b) => a.name.localeCompare(b.name));
  }

  private async apply(migration: Migration): Promise<boolean> {
    try {
      return await this.store.run(migration.transactional, async (db) => {
        if ((await this.store.applied()).has(migration.name)) {
          return false;
        }
        await migration.up(db);
        await this.store.record(migration);
        return true;
      });
    } catch (error) {
      throw new Error(`Migration ${migration.name} failed.`, { cause: error });
    }
  }

  private async undo(migration: Rollbackable): Promise<void> {
    try {
      await this.store.run(migration.transactional, async (db) => {
        await migration.down(db);
        await this.store.forget(migration.name);
      });
    } catch (error) {
      throw new Error(`Rolling back migration ${migration.name} failed.`, {
        cause: error,
      });
    }
  }

  private verifyApplied(
    migrations: readonly Migration[],
    done: ReadonlyMap<string, AppliedMigration>,
  ): void {
    const present = new Set(migrations.map((migration) => migration.name));
    for (const migration of migrations) {
      const applied = done.get(migration.name);
      if (applied !== undefined && applied.checksum !== migration.checksum) {
        throw new Error(
          `Migration ${migration.name} was changed after it was applied. Revert the change and add a new migration instead. (If the change is harmless, such as a comment, update its checksum in tessellation_migrations to ${migration.checksum}.)`,
        );
      }
    }
    for (const name of done.keys()) {
      if (!present.has(name)) {
        this.log.warn('An applied migration is missing from the directory', {
          migration: name,
        });
      }
    }
  }
}

function rollbackable(
  name: string,
  migration: Migration | undefined,
  checksum: string | undefined,
): Rollbackable {
  if (migration === undefined) {
    throw new Error(
      `Migration ${name} cannot be rolled back: it is not in the directory.`,
    );
  }
  if (checksum !== migration.checksum) {
    throw new Error(
      `Migration ${name} cannot be rolled back: it was changed after it was applied.`,
    );
  }
  if (migration.down === undefined) {
    throw new Error(
      `Migration ${name} cannot be rolled back: it has no down step.`,
    );
  }
  return { ...migration, down: migration.down };
}

function migrationState(
  migration: Migration,
  applied: AppliedMigration | undefined,
): MigrationStatus {
  if (applied === undefined) {
    return { name: migration.name, state: 'pending' };
  }
  return {
    name: migration.name,
    state: applied.checksum === migration.checksum ? 'applied' : 'changed',
    appliedAt: applied.appliedAt,
  };
}
