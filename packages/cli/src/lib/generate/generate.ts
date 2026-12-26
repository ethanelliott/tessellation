import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

import { envFile, withProfile } from '../dev.js';
import { type Dialect, DIALECTS } from '../templates/dialects.js';
import { fill } from '../templates/fill.js';
import {
  PLAIN_ROUTES,
  PLAIN_SPEC,
  RESOURCE_ROUTES,
  RESOURCE_SPEC,
  TABLE,
} from '../templates/resource.js';
import { UsageError } from '../usage-error.js';
import { addImport, addItem } from './edit-source.js';
import { type Field, parseFields } from './fields.js';
import { type Names, namesOf } from './names.js';

/** What `generate()` adds to an application. */
export interface GenerateOptions {
  /** `resource` is a table with routes and a test, `table` only the table, and `routes` a route group with a test and no table. */
  kind: 'resource' | 'routes' | 'table';
  /** The plural name: `projects`, or `order-items`. */
  name: string;
  /** The table's columns besides `id`: `['title:text', 'done:boolean', 'due:date?']`. */
  fields?: readonly string[];
  /** The singular name, where dropping the plural ending gives the wrong one. */
  singular?: string;
  /** Generates the table's migration, with the database package's command. Defaults to true. */
  migration?: boolean;
  /** The application's directory. Defaults to the working directory. */
  cwd?: string;
}

/** What `generate()` did. */
export interface Generated {
  /** The files created, relative to the application's directory. */
  readonly created: readonly string[];
  /** The files changed. */
  readonly changed: readonly string[];
  /** What is left to do by hand, such as registering routes where the providers have an unusual form. */
  readonly remaining: readonly string[];
}

interface Context {
  readonly cwd: string;
  readonly names: Names;
  readonly fields: readonly Field[];
  readonly dialect: Dialect | undefined;
  readonly app: string | undefined;
}

const APP = 'src/app.ts';
const SCHEMA = 'src/schema.ts';
const API_GROUP = /\bconst api = routes\([^()]*, \(\) => \[/;
const GROUP_PATH = /\bconst api = routes\('([^']*)', \(\) => \[/;

/**
 * Adds a table, routes or both to the application in `cwd`, in the layout
 * that `scaffold()` creates, and registers them in `src/app.ts`. It never
 * overwrites a file.
 *
 * ```ts
 * generate({ kind: 'resource', name: 'projects', fields: ['title:text'] });
 * ```
 */
export function generate(options: GenerateOptions): Generated {
  const context = contextOf(options);
  const edits = new Edits(context.cwd);
  const remaining: string[] = [];
  if (options.kind !== 'routes') {
    remaining.push(...addTable(context, edits));
  }
  if (options.kind !== 'table') {
    remaining.push(...addRoutes(context, edits, options.kind));
  }
  const { created, changed } = edits.write();
  if (options.kind !== 'routes') {
    remaining.unshift(...addMigration(context, options.migration ?? true));
  }
  return { created, changed, remaining };
}

function contextOf(options: GenerateOptions): Context {
  const cwd = resolve(options.cwd ?? process.cwd());
  const fields = parseFields(options.fields ?? []);
  if (options.kind === 'routes' && fields.length > 0) {
    throw new UsageError('routes takes no fields; use resource for a table.');
  }
  if (options.kind !== 'routes' && fields.length === 0) {
    throw new UsageError(
      `${options.kind} needs at least one field, such as title:text.`,
    );
  }
  const dialect = dialectOf(cwd);
  if (options.kind !== 'routes' && dialect === undefined) {
    throw new Error(
      'The application has no database: add @tessellation/sqlite, @tessellation/postgres or @tessellation/oracle.',
    );
  }
  return {
    cwd,
    names: namesOf(options.name, options.singular),
    fields,
    dialect,
    app: read(cwd, APP),
  };
}

function dialectOf(cwd: string): Dialect | undefined {
  const manifest = read(cwd, 'package.json');
  if (manifest === undefined) {
    throw new Error(`${cwd} has no package.json.`);
  }
  const dialects = ['sqlite', 'postgres', 'oracle'] as const;
  return dialects.find((name) => manifest.includes(`"@tessellation/${name}"`));
}

function read(cwd: string, path: string): string | undefined {
  const file = join(cwd, path);
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
}

class Edits {
  private readonly contents = new Map<string, string>();

  constructor(private readonly cwd: string) {}

  read(path: string): string | undefined {
    return this.contents.get(path) ?? read(this.cwd, path);
  }

  create(path: string, content: string): void {
    if (existsSync(join(this.cwd, path))) {
      throw new Error(`${path} exists already.`);
    }
    this.contents.set(path, content);
  }

  change(path: string, content: string): void {
    this.contents.set(path, content);
  }

  write(): Pick<Generated, 'changed' | 'created'> {
    const paths = [...this.contents.keys()];
    const exists = new Set(
      paths.filter((path) => existsSync(join(this.cwd, path))),
    );
    for (const [path, content] of this.contents) {
      const file = join(this.cwd, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    return {
      created: paths.filter((path) => !exists.has(path)),
      changed: paths.filter((path) => exists.has(path)),
    };
  }
}

function addTable({ names, fields, app }: Context, edits: Edits): string[] {
  const schema = edits.read(SCHEMA);
  if (
    new RegExp(
      String.raw`\b(?:const|type) (?:${names.list}|${names.type})\b`,
    ).test(schema ?? '')
  ) {
    throw new Error(`${SCHEMA} has ${names.list} or ${names.type} already.`);
  }
  const table = fill(TABLE, {
    ...placeholders(names),
    COLUMNS: lines(
      fields,
      ({ name, column, arguments: args, optional }) =>
        `  ${name}: ${column}(${args})${optional ? '.nullable()' : ''},`,
    ),
  });
  edits.change(
    SCHEMA,
    addImport(`${schema ?? ''}${table}`, '@tessellation/orm', [
      'id',
      'type Row',
      'table',
      ...fields.map(({ column }) => column),
    ]),
  );
  return register(edits, app, {
    openings: [
      [/\bprovideDatabase\(\{[^{}]*?\btables: \[/, names.list],
      [/\bprovideDatabase\((?=\s*\))/, `{ tables: [${names.list}] }`],
    ],
    module: 'schema',
    name: names.list,
    byHand: `Add ${names.list} from ${SCHEMA} to the tables of provideDatabase().`,
  });
}

function addRoutes(
  context: Context,
  edits: Edits,
  kind: 'resource' | 'routes',
): string[] {
  const { names, fields, dialect, app } = context;
  const values = {
    ...placeholders(names),
    DIALECT: dialect ?? '',
    EXTENSION: extensionOf(app),
    OUTPUT: lines(
      fields,
      ({ name, output, optional }) =>
        `    ${name}: ${output}${optional ? '.nullable()' : ''},`,
    ),
    INPUT: lines(
      fields,
      ({ name, input, optional }) =>
        `  ${name}: ${input}${optional ? '.nullish()' : ''},`,
    ),
    SAMPLE: lines(fields, ({ name, sample }) => `  ${name}: ${sample},`),
    PREFIX:
      /\bprovideHttp\(\{[^{}]*?\bprefix: '([^']*)'/.exec(app ?? '')?.[1] ??
      GROUP_PATH.exec(app ?? '')?.[1] ??
      '',
    ...specDatabase(dialect),
  };
  const [routes, spec] =
    kind === 'resource'
      ? [RESOURCE_ROUTES, RESOURCE_SPEC]
      : [PLAIN_ROUTES, PLAIN_SPEC];
  const module = `${names.file}-routes`;
  edits.create(`src/${module}.ts`, fill(routes, values));
  if (app !== undefined) {
    edits.create(`src/${module}.spec.ts`, fill(spec, values));
  }
  return register(edits, app, {
    openings: [
      [API_GROUP, `${names.one}Routes`],
      [/\bprovideRoutes\(/, `${names.one}Routes`],
    ],
    module,
    name: `${names.one}Routes`,
    byHand: `Pass ${names.one}Routes from src/${module}.ts to provideRoutes().`,
  });
}

interface Registration {
  readonly openings: readonly (readonly [RegExp, string])[];
  readonly module: string;
  readonly name: string;
  readonly byHand: string;
}

function register(
  edits: Edits,
  app: string | undefined,
  { openings, module, name, byHand }: Registration,
): string[] {
  const source = edits.read(APP);
  for (const [opening, item] of openings) {
    const added = addItem(source ?? '', opening, item);
    if (added !== undefined) {
      const path = `./${module}.${extensionOf(app)}`;
      edits.change(APP, addImport(added, path, [name]));
      return [];
    }
  }
  return [byHand];
}

function addMigration(
  { cwd, names, dialect = 'sqlite' }: Context,
  wanted: boolean,
): string[] {
  const args = ['generate', `create_${names.table}`, '--schema', SCHEMA];
  const program = `tessellation-${dialect}`;
  const byHand = `Generate the migration: ${program} ${args.join(' ')}`;
  const bin = wanted ? programOf(cwd, dialect) : undefined;
  if (bin === undefined) {
    return [byHand];
  }
  const { status } = spawnSync(
    process.execPath,
    [...envFile(cwd), bin, ...args],
    { cwd, env: withProfile(process.env, undefined), stdio: 'inherit' },
  );
  return status === 0 ? [] : [byHand];
}

function programOf(cwd: string, dialect: Dialect): string | undefined {
  try {
    const manifest = createRequire(join(cwd, 'package.json')).resolve(
      `@tessellation/${dialect}/package.json`,
    );
    return join(dirname(manifest), `dist/bin/tessellation-${dialect}.js`);
    // eslint-disable-next-line tessellation/require-error-cause -- the package is not installed yet, so the migration is left to the reader.
  } catch {
    return undefined;
  }
}

function placeholders(names: Names): Record<string, string> {
  return {
    LIST: names.list,
    ONE: names.one,
    TYPE: names.type,
    TABLE: names.table,
    PATH: names.path,
    LIST_LABEL: names.listLabel,
    LABEL: names.label,
    ARTICLE: /^[aeio]/.test(names.label) ? 'an' : 'a',
  };
}

function specDatabase(dialect: Dialect | undefined): Record<string, string> {
  if (dialect === undefined) {
    return { SPEC_DATABASE: '', SPEC_SKIP: '', SPEC_CONFIG: '' };
  }
  const { specDatabase: database, specSkip } = DIALECTS[dialect];
  return {
    SPEC_DATABASE: database,
    SPEC_SKIP: specSkip,
    SPEC_CONFIG: `\n      config: { ${dialect}: database },`,
  };
}

function extensionOf(app: string | undefined): string {
  return /from ['"]\.[^'"]*\.(js|ts)['"]/.exec(app ?? '')?.[1] ?? 'ts';
}

function lines(
  fields: readonly Field[],
  line: (field: Field) => string,
): string {
  return fields.map((field) => `${line(field)}\n`).join('');
}
