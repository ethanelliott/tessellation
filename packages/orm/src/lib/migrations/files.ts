import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { SqlQuery } from '../sql.js';

/**
 * What a migration module's `up` and `down` receive: queries on the
 * migration's connection, inside its transaction unless the module exports
 * `transaction = false`.
 */
export interface MigrationContext {
  /** Runs a `sql` template, or trusted SQL text that may hold several statements. Resolves with the rows of the last. */
  query: (query: SqlQuery | string) => Promise<Record<string, unknown>[]>;
}

/**
 * A migration written in TypeScript or JavaScript: a module in the migrations
 * directory exporting `up`, and `down` to undo it.
 *
 * ```ts
 * export async function up(db: MigrationContext): Promise<void> {
 *   await db.query('alter table recipes add column notes text');
 * }
 *
 * export async function down(db: MigrationContext): Promise<void> {
 *   await db.query('alter table recipes drop column notes');
 * }
 * ```
 */
export interface MigrationModule {
  up: (db: MigrationContext) => Promise<void>;
  down?: (db: MigrationContext) => Promise<void>;
  /** Set false for statements that cannot run in a transaction. */
  transaction?: boolean;
}

/**
 * Migrations that are part of the program, for one that is bundled or compiled
 * and has no directory to read them from. Each has the name of its file and is
 * the module, or the text of a `.sql` file.
 *
 * ```ts
 * import * as createNotes from '../migrations/0001_create_notes.ts';
 *
 * provideDatabase({ migrations: { '0001_create_notes.ts': createNotes } });
 * ```
 */
export type Migrations = Readonly<Record<string, MigrationModule | string>>;

/** A migration's `up` or `down`. */
export type Step = (db: MigrationContext) => Promise<void>;

/** A migration, with the checksum of its file. */
export interface Migration {
  readonly name: string;
  readonly checksum: string;
  readonly transactional: boolean;
  readonly up: Step;
  readonly down: Step | undefined;
}

const NO_TRANSACTION = /^\s*--\s*tessellation:\s*no-transaction\s*$/m;
const UNCHECKED = 'unchecked';
const MIGRATION_FILE =
  /^(?!index\.)(?!.*\.d\.m?ts$)(?!.*\.(?:spec|test)\.).*\.(?:sql|ts|mts|js|mjs)$/;

function exported(module: object, name: string): unknown {
  const value: unknown = Reflect.get(module, name);
  return value;
}

function isStep(value: unknown): value is Step {
  return typeof value === 'function';
}

function moduleMigration(
  name: string,
  checksum: string,
  loaded: unknown,
): Migration {
  if (typeof loaded !== 'object' || loaded === null) {
    throw new TypeError(`Migration ${name} is not a module.`);
  }
  const up = exported(loaded, 'up');
  const down = exported(loaded, 'down');
  const transaction = exported(loaded, 'transaction');
  if (!isStep(up) || (down !== undefined && !isStep(down))) {
    throw new TypeError(
      `Migration ${name} must export an async up(db) function, and may export down(db).`,
    );
  }
  return { name, checksum, transactional: transaction !== false, up, down };
}

function leadingComments(text: string): string {
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed !== '' && !trimmed.startsWith('--')) {
      break;
    }
    lines.push(line);
  }
  return lines.join('\n');
}

function sqlMigration(name: string, checksum: string, text: string): Migration {
  return {
    name,
    checksum,
    transactional: !NO_TRANSACTION.test(leadingComments(text)),
    up: async (db) => {
      await db.query(text);
    },
    down: undefined,
  };
}

export function normalized(text: string): string {
  return text.replaceAll('\r\n', '\n');
}

function checksumOf(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

async function readMigration(
  directory: string,
  name: string,
): Promise<Migration> {
  const path = join(directory, name);
  const text = normalized(await readFile(path, 'utf8'));
  const checksum = checksumOf(text);
  if (name.endsWith('.sql')) {
    return sqlMigration(name, checksum, text);
  }
  const loaded: unknown = await import(pathToFileURL(path).href);
  return moduleMigration(name, checksum, loaded);
}

function givenMigration(
  name: string,
  migration: MigrationModule | string,
): Migration {
  if (
    !MIGRATION_FILE.test(name) ||
    name.endsWith('.sql') !== (typeof migration === 'string')
  ) {
    throw new TypeError(
      `Migration "${name}" must have the name of its file, such as 0001_create_notes.ts for a module or 0001_create_notes.sql for text.`,
    );
  }
  if (typeof migration === 'string') {
    const text = normalized(migration);
    return sqlMigration(name, checksumOf(text), text);
  }
  return moduleMigration(name, UNCHECKED, migration);
}

/** Whether a migration is the one applied, as far as their checksums tell. */
export function isUnchanged(checksum: string, applied: string): boolean {
  return (
    checksum === applied || checksum === UNCHECKED || applied === UNCHECKED
  );
}

export async function migrationFiles(directory: string): Promise<string[]> {
  return (await readdir(directory))
    .filter((file) => MIGRATION_FILE.test(file))
    .sort();
}

export function isMigrations(value: unknown): value is Migrations {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.keys(value).every((name) => MIGRATION_FILE.test(name))
  );
}

/** The migrations given in code, or in a directory of `.sql` files and modules, in name order. */
export async function readMigrations(
  source: string | Migrations,
): Promise<Migration[]> {
  if (typeof source !== 'string') {
    return Object.keys(source)
      .sort()
      .map((name) => givenMigration(name, source[name]));
  }
  const files = await migrationFiles(source);
  return Promise.all(files.map(async (name) => readMigration(source, name)));
}

/** Takes migrations given in code out of a database's options, leaving its settings. */
export function withoutMigrations<
  O extends { readonly migrations?: string | Migrations | undefined },
>({
  migrations,
  ...options
}: O): {
  readonly migrations: Migrations | undefined;
  readonly settings: Omit<O, 'migrations'> & { migrations?: string };
} {
  return typeof migrations === 'string'
    ? { migrations: undefined, settings: { ...options, migrations } }
    : { migrations, settings: options };
}
