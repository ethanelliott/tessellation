import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type pg from 'pg';

import type { SqlQuery } from './sql.js';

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

export type Step = (db: MigrationContext) => Promise<void>;

export interface Migration {
  readonly name: string;
  readonly checksum: string;
  readonly transactional: boolean;
  readonly up: Step;
  readonly down: Step | undefined;
}

const NO_TRANSACTION = /^\s*--\s*tessellation:\s*no-transaction\s*$/m;
const MIGRATION_FILE =
  /^(?!.*\.d\.m?ts$)(?!.*\.(?:spec|test)\.).*\.(?:sql|ts|mts|js|mjs)$/;

export function migrationContext(client: pg.ClientBase): MigrationContext {
  return {
    query: async (query) => {
      const result: unknown =
        typeof query === 'string'
          ? await client.query(query)
          : await client.query({ text: query.text, values: [...query.values] });
      return rowsOf(Array.isArray(result) ? result.at(-1) : result);
    },
  };
}

function rowsOf(result: unknown): Record<string, unknown>[] {
  if (typeof result !== 'object' || result === null || !('rows' in result)) {
    return [];
  }
  const { rows } = result;
  return Array.isArray(rows) ? rows.filter(isRecord) : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function exported(module: object, name: string): unknown {
  const value: unknown = Reflect.get(module, name);
  return value;
}

function isStep(value: unknown): value is Step {
  return typeof value === 'function';
}

async function loadModule(
  path: string,
  name: string,
): Promise<MigrationModule> {
  const loaded: unknown = await import(pathToFileURL(path).href);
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
  return {
    up,
    ...(isStep(down) ? { down } : {}),
    transaction: transaction !== false,
  };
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

async function readMigration(
  directory: string,
  name: string,
): Promise<Migration> {
  const path = join(directory, name);
  const text = (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
  const checksum = createHash('sha256').update(text).digest('hex');
  if (name.endsWith('.sql')) {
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
  const module = await loadModule(path, name);
  return {
    name,
    checksum,
    transactional: module.transaction !== false,
    up: module.up,
    down: module.down,
  };
}

/** The migrations in `directory`, in name order: `.sql` files and modules. */
export async function readMigrations(directory: string): Promise<Migration[]> {
  const files = (await readdir(directory))
    .filter((file) => MIGRATION_FILE.test(file))
    .sort();
  return Promise.all(files.map(async (name) => readMigration(directory, name)));
}
