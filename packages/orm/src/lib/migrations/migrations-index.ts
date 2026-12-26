import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { templateLiteral } from '../schema/template-literal.js';
import type { DatabaseFinding } from './doctor.js';
import {
  isMigrations,
  migrationFiles,
  type Migrations,
  normalized,
} from './files.js';
import type { MigrationLog } from './migrator.js';

const FILE = 'index.ts';
const MARK = '// Written by tessellation';

function indexPath(directory: string): string {
  return join(directory, FILE);
}

async function isWritten(path: string): Promise<boolean> {
  return (await readFile(path, 'utf8')).trimStart().startsWith(MARK);
}

export async function writeMigrationsIndex(
  directory: string,
  { program, importFrom }: { program: string; importFrom: string },
): Promise<string> {
  const path = indexPath(directory);
  if (existsSync(path) && !(await isWritten(path))) {
    throw new Error(
      `${path} was not written by this command. Move it away, or keep the list in it yourself.`,
    );
  }
  const files = await migrationFiles(directory);
  const modules = files.filter((file) => !file.endsWith('.sql'));
  const imported = new Map(
    modules.map((file, index) => [file, `migration${index + 1}`]),
  );
  const entries = await Promise.all(
    files.map(async (file) => {
      const value =
        imported.get(file) ??
        templateLiteral(
          normalized(await readFile(join(directory, file), 'utf8')),
        );
      return `  ${quoted(file)}: ${value},\n`;
    }),
  );
  const imports = [...imported].map(
    ([file, name]) => `import * as ${name} from ${quoted(`./${file}`)};\n`,
  );
  await writeFile(
    path,
    [
      `// Written by ${program} index, and kept by generate. Don't edit it.\n\n`,
      `import type { Migrations } from '${importFrom}';\n\n`,
      ...imports,
      imports.length === 0 ? '' : '\n',
      `export const migrations: Migrations = {\n`,
      ...entries,
      '};\n',
    ].join(''),
  );
  return path;
}

export async function updateMigrationsIndex(
  directory: string,
  names: { program: string; importFrom: string },
): Promise<string | undefined> {
  const path = indexPath(directory);
  return existsSync(path) && (await isWritten(path))
    ? writeMigrationsIndex(directory, names)
    : undefined;
}

export async function indexDifferences(directory: string): Promise<string[]> {
  const path = indexPath(directory);
  if (!existsSync(path)) {
    return [];
  }
  const loaded: unknown = await import(pathToFileURL(path).href);
  const listed: unknown =
    typeof loaded === 'object' && loaded !== null && 'migrations' in loaded
      ? loaded.migrations
      : undefined;
  if (!isMigrations(listed)) {
    return [];
  }
  const files = await migrationFiles(directory);
  const present = new Set(files);
  const changed = await Promise.all(
    files.map(async (file) => {
      const text = listed[file];
      return (
        typeof text === 'string' &&
        normalized(text) !==
          normalized(await readFile(join(directory, file), 'utf8'))
      );
    }),
  );
  return [
    ...files
      .filter((file) => !Object.hasOwn(listed, file))
      .map((file) => `${file} is not in ${path}`),
    ...files
      .filter((_file, index) => changed[index])
      .map((file) => `${file} has changed since it was put in ${path}`),
    ...Object.keys(listed)
      .filter((file) => !present.has(file))
      .map((file) => `${file} is in ${path}, but there is no such file`),
  ];
}

async function unlisted(
  given: Migrations | undefined,
  directory: string | undefined,
): Promise<string[]> {
  if (
    given === undefined ||
    directory === undefined ||
    !existsSync(directory)
  ) {
    return [];
  }
  return (await migrationFiles(directory)).filter(
    (file) => !Object.hasOwn(given, file),
  );
}

export async function warnOfUnlisted(
  given: Migrations | undefined,
  directory: string | undefined,
  log: MigrationLog,
): Promise<void> {
  const files = await unlisted(given, directory);
  if (files.length > 0) {
    log.warn(
      'Migrations of the directory are missing from the list given to provideDatabase(), so they are not applied',
      { directory, migrations: files },
    );
  }
}

export async function examineMigrationList(
  database: string,
  given: Migrations | undefined,
  directory: string | undefined,
): Promise<DatabaseFinding[]> {
  const files = await unlisted(given, directory);
  return files.length === 0
    ? []
    : [
        {
          level: 'problem',
          message: `The migrations given to provideDatabase() for ${database} leave out some of the directory ${directory ?? ''}, which are never applied: ${files.join(', ')}.`,
          fix: 'Add them to the list, or let the index command of the database package write it.',
        },
      ];
}

function quoted(text: string): string {
  return `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}
