import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AnyTable } from '../table.js';
import { diffSchema, type SchemaChange, type TableChange } from './diff.js';
import {
  type ColumnDialect,
  type DatabaseSchema,
  describeTables,
  quoted,
} from './schema.js';
import { templateLiteral } from './template-literal.js';

export interface RenderedMigration {
  readonly statements: readonly string[];
  /** False when the statements manage their own transaction. */
  readonly transactional: boolean;
  readonly warnings: readonly string[];
}

/** How a database describes and changes tables. */
export interface SchemaDialect extends ColumnDialect {
  readonly name: string;
  /** The package generated migrations import `MigrationContext` from. */
  readonly importFrom: string;
  /** Starts a transaction, for a step that needs one in a migration that opts out. */
  readonly begin: string;
  render: (changes: readonly SchemaChange[]) => RenderedMigration;
  /** Whether the database refuses this change to a table while views read it. */
  disturbsViews: (change: TableChange) => boolean;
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
  /** The migration module: `up` and `down` steps that run SQL. */
  readonly source: string;
  readonly changes: readonly SchemaChange[];
  readonly warnings: readonly string[];
}

const MIGRATION_FILE = /\.(?:sql|ts|mts|js|mjs)$/;

/**
 * Writes a migration module that brings the schema the existing migrations
 * produce to the one the tables define, with a `down` step that brings it
 * back. Resolves with undefined when they match.
 */
export async function generateMigration(
  options: GenerateOptions,
): Promise<GeneratedMigration | undefined> {
  const desired = describeTables(options.tables, options.dialect);
  const { disturbsViews } = options.dialect;
  const changes = diffSchema(options.current, desired, { disturbsViews });
  if (changes.length === 0) {
    return undefined;
  }
  const up = options.dialect.render(changes);
  const reverse = reverseChanges(options.current, desired, disturbsViews);
  const down = options.dialect.render(reverse);
  const undoing = options.dialect.render(
    reverse.filter((change) => change.kind !== 'dropTable'),
  );
  const warnings = [
    ...renameHints(changes, options.dialect),
    ...up.warnings,
    ...undoing.warnings.map((warning) => `down: ${warning}`),
  ];
  const source = migrationModule({
    dialect: options.dialect,
    up,
    down,
    warnings,
  });
  const file = await writeMigration(options.directory, options.name, source);
  return { file, source, changes, warnings };
}

export async function writeMigration(
  directory: string,
  name: string,
  source: string,
): Promise<string> {
  await mkdir(directory, { recursive: true });
  const file = join(
    directory,
    `${await nextNumber(directory)}_${slug(name)}.ts`,
  );
  await writeFile(file, source, { flag: 'wx' });
  return file;
}

function reverseChanges(
  current: DatabaseSchema,
  desired: DatabaseSchema,
  disturbsViews: SchemaDialect['disturbsViews'],
): SchemaChange[] {
  const before = namesIn(current);
  const names = namesIn(desired);
  const others = current.views.filter(({ name }) => !names.has(name));
  return diffSchema(
    { ...desired, views: [...desired.views, ...others] },
    {
      ...current,
      tables: current.tables.filter((table) => names.has(table.name)),
    },
    { drop: [...names].filter((name) => !before.has(name)), disturbsViews },
  );
}

function namesIn({ tables, views }: DatabaseSchema): Set<string> {
  return new Set([...tables, ...views].map(({ name }) => name));
}

interface ModuleParts {
  readonly dialect: SchemaDialect;
  readonly up: RenderedMigration;
  readonly down: RenderedMigration;
  readonly warnings: readonly string[];
}

function migrationModule(parts: ModuleParts): string {
  const transactional = parts.up.transactional && parts.down.transactional;
  const lines = [
    '// Generated from the table definitions. Review it before it is applied.',
    ...parts.warnings.map((warning) => `// WARNING: ${warning}`),
    '',
    `import type { MigrationContext } from '${parts.dialect.importFrom}';`,
    '',
  ];
  if (!transactional) {
    lines.push('export const transaction = false;', '');
  }
  lines.push(
    step('up', statements(parts.up, transactional, parts.dialect)),
    '',
    step('down', statements(parts.down, transactional, parts.dialect)),
  );
  return `${lines.join('\n')}\n`;
}

function statements(
  rendered: RenderedMigration,
  transactional: boolean,
  dialect: SchemaDialect,
): readonly string[] {
  return transactional || !rendered.transactional
    ? rendered.statements
    : [dialect.begin, ...rendered.statements, 'commit'];
}

function step(name: string, sql: readonly string[]): string {
  const body = sql.map(
    (statement) => `  await db.query(${templateLiteral(statement)});`,
  );
  return `export async function ${name}(db: MigrationContext): Promise<void> {\n${body.join('\n')}\n}`;
}

function renameHints(
  changes: readonly SchemaChange[],
  dialect: SchemaDialect,
): string[] {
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
        `${dropped.table.name}.${dropped.column.name} is dropped and ${added.column.name} added. If it was renamed, replace both with: alter table ${quoted(dialect, dropped.table.name)} rename column ${quoted(dialect, dropped.column.name)} to ${quoted(dialect, added.column.name)}`,
      );
    }
  }
  return hints;
}

async function nextNumber(directory: string): Promise<string> {
  const files = (await readdir(directory)).filter((file) =>
    MIGRATION_FILE.test(file),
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
