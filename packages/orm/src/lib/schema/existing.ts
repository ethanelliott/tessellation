import { migrationFiles } from '../migrations/files.js';
import { type AnyTable, metaOf } from '../table.js';
import { type SchemaDialect, writeMigration } from './generate.js';
import { templateLiteral } from './template-literal.js';
import { withCauses } from './with-causes.js';

/** Tables of a database that something else made, as SQL that makes them again. */
export interface ExistingTables {
  /** Those of the wanted tables that the database has. */
  readonly names: readonly string[];
  /** The other tables of the database. */
  readonly others: readonly string[];
  readonly statements: readonly string[];
  readonly warnings: readonly string[];
}

/** Reads the tables of a database that something else made. */
export interface ExistingDatabase {
  /** A query with the column `exists`: whether the database has the table. */
  readonly probe: (table: string) => string;
  /** The wanted tables of the database at `url`. */
  readonly read: (
    url: string,
    wanted: readonly string[],
  ) => Promise<ExistingTables>;
  /** The same of a scratch database, after the migrations in `directory`. */
  readonly rebuild: (
    directory: string,
    wanted: readonly string[],
  ) => Promise<ExistingTables>;
}

interface BaselineOptions {
  readonly database: ExistingDatabase;
  readonly url: string;
  readonly tables: readonly AnyTable[];
  readonly dialect: SchemaDialect;
  readonly directory: string;
  readonly name: string;
}

interface Baseline {
  readonly file: string;
  readonly names: readonly string[];
  readonly others: readonly string[];
  readonly missing: readonly string[];
  readonly warnings: readonly string[];
}

export async function writeBaseline(
  options: BaselineOptions,
): Promise<Baseline> {
  const { database, directory, dialect, url } = options;
  const earlier = (await migrationFiles(directory)).at(0);
  if (earlier !== undefined) {
    throw new Error(
      `--baseline writes the first migration, but ${directory} already has ${earlier}.`,
    );
  }
  const wanted = options.tables
    .map(metaOf)
    .filter(({ view }) => view === undefined)
    .map(({ name }) => name);
  const existing = await database.read(url, wanted);
  const { names, others, statements } = existing;
  const first = names.at(0);
  if (first === undefined) {
    throw new Error(
      `The database at --url has none of the tables that --schema exports: ${wanted.join(', ')}.`,
    );
  }
  const file = await writeMigration(
    directory,
    options.name,
    baselineModule(dialect.importFrom, database.probe(first), existing),
  );
  return {
    file,
    names,
    others,
    missing: wanted.filter((name) => !names.includes(name)),
    warnings: [
      ...existing.warnings,
      ...(await rebuildProblems(options, wanted, statements)),
    ],
  };
}

async function rebuildProblems(
  { database, directory }: BaselineOptions,
  wanted: readonly string[],
  statements: readonly string[],
): Promise<string[]> {
  try {
    const rebuilt = await database.rebuild(directory, wanted);
    return [
      ...statements
        .filter((statement) => !rebuilt.statements.includes(statement))
        .map((statement) => `not the same when built again: ${statement}`),
      ...rebuilt.statements
        .filter((statement) => !statements.includes(statement))
        .map((statement) => `came out in its place: ${statement}`),
    ];
  } catch (error) {
    return [`could not build it to compare: ${withCauses(error)}`];
  }
}

function baselineModule(
  importFrom: string,
  probe: string,
  { statements, warnings }: ExistingTables,
): string {
  return [
    '// The tables as another tool made them. Does nothing in the database that has them.',
    ...warnings.map((warning) => `// WARNING: ${warning}`),
    '',
    `import type { MigrationContext } from '${importFrom}';`,
    '',
    'export async function up(db: MigrationContext): Promise<void> {',
    `  const [found] = await db.query(${templateLiteral(probe)});`,
    '  if (found?.exists === true) {',
    '    return;',
    '  }',
    ...statements.map(
      (statement) => `  await db.query(${templateLiteral(statement)});`,
    ),
    '}',
    '',
  ].join('\n');
}
