import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AnyTable } from '../table.js';
import { diffSchema, type SchemaChange } from './diff.js';
import {
  type ColumnDialect,
  type DatabaseSchema,
  describeTables,
} from './schema.js';

export interface RenderedMigration {
  readonly statements: readonly string[];
  /** False when the statements manage their own transaction. */
  readonly transactional: boolean;
  readonly warnings: readonly string[];
}

/** How a database describes and changes tables. */
export interface SchemaDialect extends ColumnDialect {
  readonly name: string;
  render: (changes: readonly SchemaChange[]) => RenderedMigration;
}

export interface GenerateOptions {
  readonly tables: readonly AnyTable[];
  /** The schema the existing migrations produce. */
  readonly current: DatabaseSchema;
  readonly dialect: SchemaDialect;
  readonly directory: string;
  /** A few words for the file name, such as `add_recipe_tags`. */
  readonly name: string;
}

export interface GeneratedMigration {
  readonly file: string;
  readonly sql: string;
  readonly changes: readonly SchemaChange[];
  readonly warnings: readonly string[];
}

/**
 * Writes a migration that brings the schema the existing migrations produce
 * to the one the tables define. Resolves with undefined when they match.
 */
export async function generateMigration(
  options: GenerateOptions,
): Promise<GeneratedMigration | undefined> {
  const desired = describeTables(options.tables, options.dialect);
  const changes = diffSchema(options.current, desired);
  if (changes.length === 0) {
    return undefined;
  }
  const rendered = options.dialect.render(changes);
  const warnings = [...renameHints(changes), ...rendered.warnings];
  const sql = migrationText(rendered, warnings);
  await mkdir(options.directory, { recursive: true });
  const file = join(
    options.directory,
    `${await nextNumber(options.directory)}_${slug(options.name)}.sql`,
  );
  await writeFile(file, sql, { flag: 'wx' });
  return { file, sql, changes, warnings };
}

function migrationText(
  rendered: RenderedMigration,
  warnings: readonly string[],
): string {
  const header = [
    '-- Generated from the table definitions. Review it before it is applied.',
  ];
  if (!rendered.transactional) {
    header.push('-- tessellation: no-transaction');
  }
  for (const warning of warnings) {
    header.push(`-- WARNING: ${warning}`);
  }
  return `${header.join('\n')}\n\n${rendered.statements.map((statement) => `${statement};`).join('\n\n')}\n`;
}

function renameHints(changes: readonly SchemaChange[]): string[] {
  const hints: string[] = [];
  for (const dropped of changes) {
    if (dropped.kind !== 'dropColumn') {
      continue;
    }
    const added = changes.find(
      (change) =>
        change.kind === 'addColumn' && change.table.name === dropped.table.name,
    );
    if (added?.kind === 'addColumn') {
      hints.push(
        `${dropped.table.name}.${dropped.column.name} is dropped and ${added.column.name} added. If it was renamed, replace both with: alter table "${dropped.table.name}" rename column "${dropped.column.name}" to "${added.column.name}"`,
      );
    }
  }
  return hints;
}

async function nextNumber(directory: string): Promise<string> {
  const files = (await readdir(directory)).filter((file) =>
    file.endsWith('.sql'),
  );
  let highest = 0;
  let width = 4;
  for (const file of files) {
    const digits = /^(\d+)_/.exec(file)?.[1];
    if (digits !== undefined) {
      highest = Math.max(highest, Number(digits));
      width = Math.max(width, digits.length);
    }
  }
  return String(highest + 1).padStart(width, '0');
}

function slug(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '');
  if (cleaned === '') {
    throw new TypeError(
      'Name the migration with a few words, such as add_recipe_tags.',
    );
  }
  return cleaned;
}

/** How the database differs from the tables' definitions; empty when it matches. */
export function schemaChanges(
  tables: readonly AnyTable[],
  current: DatabaseSchema,
  dialect: ColumnDialect,
): SchemaChange[] {
  return diffSchema(current, describeTables(tables, dialect));
}
