import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import {
  type DatabaseChoice,
  generate,
  runCli,
  scaffold,
} from '../../index.js';
import { addImport, addItem } from './edit-source.js';
import { namesOf } from './names.js';

const WORKSPACE = resolve(import.meta.dirname, '../../../../..');
const SCRATCH = resolve(import.meta.dirname, '../../../out-tsc/generate');

const read = (directory: string, path: string): string =>
  readFileSync(join(directory, path), 'utf8');

function project(database: DatabaseChoice = 'sqlite'): string {
  const directory = join(
    mkdtempSync(join(tmpdir(), 'tessellation-generate-')),
    'app',
  );
  scaffold({ directory, database });
  return directory;
}

function installed(database: DatabaseChoice): string {
  const directory = join(SCRATCH, database);
  rmSync(directory, { recursive: true, force: true });
  scaffold({ directory, database });
  const scope = join(directory, 'node_modules/@tessellation');
  mkdirSync(scope, { recursive: true });
  for (const name of ['core', 'http', 'orm', 'sqlite', 'postgres']) {
    symlinkSync(join(WORKSPACE, 'packages', name), join(scope, name));
  }
  return directory;
}

function run(directory: string, script: string, args: string[]): string {
  return execFileSync(
    process.execPath,
    [join(WORKSPACE, 'node_modules', script), ...args],
    {
      cwd: directory,
      encoding: 'utf8',
      env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
    },
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

const FIELDS = [
  'title',
  'seats:integer',
  'rating:number?',
  'unit-price:decimal',
  'open:boolean',
  'day:date',
  'startsAt:timestamp?',
  'reference:uuid',
  "status:draft,it's on",
];

describe('generate()', () => {
  it.each<DatabaseChoice>(['sqlite', 'postgres'])(
    'adds a resource to a %s application that type-checks and passes its test',
    (database) => {
      const directory = installed(database);

      const generated = generate({
        kind: 'resource',
        name: 'order-items',
        fields: FIELDS,
        cwd: directory,
      });
      const plain = generate({
        kind: 'routes',
        name: 'reports',
        cwd: directory,
      });

      expect(generated).toEqual({
        created: ['src/order-item-routes.ts', 'src/order-item-routes.spec.ts'],
        changed: ['src/schema.ts', 'src/app.ts'],
        remaining: [],
      });
      expect(plain.remaining).toEqual([]);
      const app = read(directory, 'src/app.ts');
      expect(app).toContain('tables: [notes, orderItems]');
      expect(app).toContain(
        'provideRoutes(noteRoutes, orderItemRoutes, reportRoutes)',
      );
      expect(
        read(directory, 'migrations/0002_create_order_items.ts'),
      ).toContain('create table "order_items"');
      run(directory, 'typescript/bin/tsc', [
        '-p',
        '.',
        '--noUncheckedIndexedAccess',
      ]);
      expect(run(directory, 'vitest/vitest.mjs', ['run'])).toMatch(
        database === 'postgres' && process.env['DATABASE_URL'] === undefined
          ? /4 skipped/
          : /Tests\s+4 passed/,
      );
    },
  );

  it('adds routes to an application without a database', () => {
    const directory = installed('none');

    generate({ kind: 'routes', name: 'reports', cwd: directory });

    expect(run(directory, 'vitest/vitest.mjs', ['run'])).toMatch(
      /Tests\s+2 passed/,
    );
    expect(() =>
      generate({
        kind: 'table',
        name: 'tags',
        fields: ['name'],
        cwd: directory,
      }),
    ).toThrow('has no database');
  });

  it('adds routes beside the others of an application with accounts', () => {
    const directory = join(
      mkdtempSync(join(tmpdir(), 'tessellation-generate-')),
      'app',
    );
    scaffold({ directory, admin: true });

    const { remaining } = generate({
      kind: 'routes',
      name: 'reports',
      cwd: directory,
    });

    expect(remaining).toEqual([]);
    expect(read(directory, 'src/app.ts')).toContain(
      "routes('/api', () => [memberRoutes, noteRoutes, reportRoutes]);",
    );
    expect(read(directory, 'src/report-routes.spec.ts')).toContain(
      "'/api/reports",
    );
  });

  it('says what is left where it cannot register or migrate', () => {
    const directory = project();
    const app = 'export const appProviders = () => everything;\n';
    writeFileSync(join(directory, 'src/app.ts'), app);

    const { remaining } = generate({
      kind: 'resource',
      name: 'tags',
      fields: ['name'],
      cwd: directory,
    });

    expect(remaining).toEqual([
      'Generate the migration: tessellation db generate create_tags',
      'Add tags from src/schema.ts to the tables of provideDatabase().',
      'Pass tagRoutes from src/tag-routes.ts to provideRoutes().',
    ]);
    expect(read(directory, 'src/app.ts')).toBe(app);
  });

  it('changes nothing when a table or file is there already', () => {
    const directory = project();
    const schema = read(directory, 'src/schema.ts');
    const add = (kind: 'resource' | 'table', name: string) => (): unknown =>
      generate({ kind, name, fields: ['name'], cwd: directory });

    expect(add('table', 'notes')).toThrow('has notes or Note already');
    writeFileSync(join(directory, 'src/tag-routes.ts'), '');
    expect(add('resource', 'tags')).toThrow('src/tag-routes.ts exists already');
    writeFileSync(
      join(directory, 'src/schema.ts'),
      'export const { users, tags } = relations({});\n',
    );
    expect(add('table', 'tags')).toThrow('has tags or Tag already');
    writeFileSync(join(directory, 'src/schema.ts'), schema);
    expect(read(directory, 'src/schema.ts')).toBe(schema);
  });
});

describe('tessellation generate', () => {
  it('reports what it wrote, and explains wrong arguments', async () => {
    const directory = project();
    vi.spyOn(process, 'cwd').mockReturnValue(directory);
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

    expect(
      await runCli(['generate', 'table', 'people', 'name', '--no-migration']),
    ).toBe(0);
    expect(out.mock.calls.join('')).toBe(
      'Changed src/schema.ts\nChanged src/app.ts\n\nLeft to do:\n  Generate the migration: tessellation db generate create_people\n',
    );

    for (const [args, message] of [
      [['widget', 'x'], 'generate takes resource, table, routes'],
      [['table'], 'generate takes resource, table, routes'],
      [['table', 'tags'], 'needs at least one field'],
      [['table', 'tags', 'name:string'], 'Use text, integer'],
      [['table', 'tags', 'id:integer'], 'has an id already'],
      [['table', 'tags', 'a', 'a'], 'Two fields are named "a"'],
      [['table', '../tags', 'a'], 'not a valid name'],
      [['routes', 'tags', 'name'], 'routes takes no fields'],
    ] as const) {
      expect(await runCli(['generate', ...args])).toBe(2);
      expect(err.mock.calls.join('')).toContain(message);
      err.mockClear();
    }
    expect(existsSync(join(directory, 'src/tag-routes.ts'))).toBe(false);
  });
});

describe('namesOf()', () => {
  it.each([
    ['categories', 'category'],
    ['order_items', 'orderItem'],
    ['statuses', 'status'],
    ['status', 'status'],
    ['people', 'people'],
    ['boxes', 'box'],
    ['releases', 'release'],
    ['address', 'address'],
  ])('knows the singular of %s is %s', (plural, singular) => {
    expect(namesOf(plural).one).toBe(singular);
  });

  it('takes the singular of irregular names', () => {
    expect(namesOf('team-people', 'team-person')).toMatchObject({
      type: 'TeamPerson',
      table: 'team_people',
      file: 'team-person',
    });
  });
});

describe('editing source', () => {
  it('adds to lists in any layout, past strings and comments', () => {
    const add = (source: string): string | undefined =>
      addItem(source, /\buse\(/, 'c');

    expect(add('use()')).toBe('use(c)');
    expect(add("// use(\nuse(a, f(')'))")).toBe("// use(\nuse(a, f(')'), c)");
    expect(add('[\n  use(\n    a,\n    b, // last )\n  ),\n]')).toBe(
      '[\n  use(\n    a,\n    b, // last )\n    c,\n  ),\n]',
    );
    expect(add('use(\n  a\n)')).toBe('use(\n  a,\n  c,\n)');
    expect(add('use(a')).toBeUndefined();
    expect(add('"use(a)"')).toBeUndefined();
  });

  it('adds to an import, or adds one', () => {
    const source = "import { b, type C } from 'x';\nimport d from './d.js';\n";

    expect(addImport(source, 'x', ['a', 'b'])).toBe(
      "import { a, b, type C } from 'x';\nimport d from './d.js';\n",
    );
    expect(addImport(source, './e.js', ['e'])).toBe(
      `${source}import { e } from './e.js';\n`,
    );
    expect(addImport('', './e.js', ['e'])).toBe(
      "import { e } from './e.js';\n\n",
    );
  });
});
