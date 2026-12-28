import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import {
  ConfigError,
  type ConfigFormat,
  type ConfigIssue,
  type ConfigOptions,
  type ConfigSection,
  ConfigService,
  defineConfig,
  inject,
  Injector,
  NoProviderError,
  provideConfig,
  provideConfigFormat,
  provideConfigOptions,
  provideConfigValues,
  type Provider,
  settings,
  type StandardSchemaV1,
} from '../../index.js';
import { CONFIG_SECTIONS, readConfigSection } from '../../integration.js';

const DatabaseConfig = defineConfig(
  'database',
  z.object({
    url: z.string(),
    pool: z
      .object({ max: z.coerce.number().int().positive().default(10) })
      .prefault({}),
    replicas: z.array(z.string()).default([]),
  }),
);

const HttpConfig = defineConfig(
  'http',
  z.object({ port: z.coerce.number().int().default(8080) }),
);

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function writeConfig(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), 'tessellation-config-'));
  directories.push(directory);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(directory, name), content);
  }
  return directory;
}

function setup(
  options: ConfigOptions,
  sections: readonly ConfigSection<unknown>[] = [DatabaseConfig, HttpConfig],
  extra: Provider[] = [],
): Injector {
  return Injector.create({
    providers: [
      provideConfigOptions({ env: {}, profiles: [], ...options }),
      sections.map((section) => provideConfig(section)),
      ...extra,
    ],
  });
}

function issues(injector: Injector): ConfigIssue[] {
  try {
    injector
      .get(ConfigService)
      .validate(injector.get(CONFIG_SECTIONS, { optional: true }) ?? []);
  } catch (error) {
    if (error instanceof ConfigError) {
      return [...error.issues];
    }
    throw error;
  }
  return [];
}

describe('config', () => {
  describe('sections', () => {
    it('gives each section only its own validated, typed value', () => {
      const injector = setup({
        values: { database: { url: 'postgres://db' }, http: { port: 9000 } },
      });

      const database = injector.get(DatabaseConfig);

      expectTypeOf(database).toEqualTypeOf<{
        url: string;
        pool: { max: number };
        replicas: string[];
      }>();
      expect(database).toEqual({
        url: 'postgres://db',
        pool: { max: 10 },
        replicas: [],
      });
      expect(injector.get(HttpConfig)).toEqual({ port: 9000 });
      expect(injector.get(DatabaseConfig)).toBe(database);
    });

    it('works with inject() in services', () => {
      class Database {
        readonly config = inject(DatabaseConfig);
      }
      const injector = setup({ values: { database: { url: 'x' } } });

      expect(injector.get(Database).config.url).toBe('x');
    });

    it('applies schema defaults when a section is absent', () => {
      const injector = setup({ values: {} });

      expect(injector.get(HttpConfig)).toEqual({ port: 8080 });
    });

    it('applies schema defaults when a section is empty', () => {
      const directory = writeConfig({ 'application.yaml': 'http:\n' });

      expect(setup({ directory }, [HttpConfig]).get(HttpConfig)).toEqual({
        port: 8080,
      });
    });

    it('requires sections to be registered before they are injected', () => {
      const injector = Injector.create({
        providers: [provideConfigValues({})],
      });

      expect(() => injector.get(HttpConfig)).toThrow(NoProviderError);
      expect(() => injector.get(HttpConfig)).toThrow(
        'No provider for config section "http"',
      );
    });

    it('rejects invalid section keys', () => {
      expect(() => defineConfig('my.section', z.object({}))).toThrow(
        'Invalid config section key "my.section"',
      );
    });

    it('throws a ConfigError naming the problems when a section is invalid', () => {
      const injector = setup({ values: { database: { pool: { max: -1 } } } });

      expect(() => injector.get(DatabaseConfig)).toThrow(ConfigError);
      expect(issues(injector).map((issue) => issue.path)).toEqual([
        'database.url',
        'database.pool.max',
      ]);
    });

    it('rejects asynchronous schemas', () => {
      const AsyncConfig = defineConfig(
        'async',
        z.object({}).refine(() => Promise.resolve(true)),
      );
      const injector = setup({ values: { async: {} } }, [AsyncConfig]);

      expect(issues(injector)).toEqual([
        {
          path: 'async',
          message:
            'The schema validates asynchronously; config schemas must be synchronous.',
        },
      ]);
    });

    it('accepts any Standard Schema', () => {
      const schema: StandardSchemaV1<unknown, string> = {
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: (value) =>
            typeof value === 'string'
              ? { value: value.toUpperCase() }
              : { issues: [{ message: 'Expected a string.' }] },
        },
      };
      const NameConfig = defineConfig('name', schema);
      const injector = setup({ values: { name: 'app' } }, [NameConfig]);

      expect(injector.get(NameConfig)).toBe('APP');
    });
  });

  describe('validation', () => {
    it('reports every problem across sections at once, with sources', () => {
      const directory = writeConfig({
        'application.yaml': [
          'database:',
          '  url: 42',
          'http:',
          '  port: ${env:PORT}',
          'databse:',
          '  url: typo',
        ].join('\n'),
      });
      const injector = setup({ directory, env: { PORT: 'abc' } });

      let error: unknown;
      try {
        injector.get(ConfigService).validate(injector.get(CONFIG_SECTIONS));
      } catch (caughtError) {
        error = caughtError;
      }

      const source = join(directory, 'application.yaml');
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).issues).toEqual([
        {
          path: 'database.url',
          message: 'Invalid input: expected string, received number',
          source,
        },
        {
          path: 'http.port',
          message: 'Invalid input: expected number, received NaN',
          source: `${source}, env PORT`,
        },
        {
          path: 'databse',
          message: 'Unknown config section. Did you mean "database"?',
          source,
        },
      ]);
      expect((error as ConfigError).message).toBe(
        [
          'Invalid configuration (profiles: none):',
          `  database.url  Invalid input: expected string, received number (${source})`,
          `  http.port     Invalid input: expected number, received NaN (${source}, env PORT)`,
          `  databse       Unknown config section. Did you mean "database"? (${source})`,
        ].join('\n'),
      );
    });

    it('explains that placeholder values are strings', () => {
      const StrictConfig = defineConfig(
        'strict',
        z.object({ port: z.number() }),
      );
      const injector = setup(
        { values: { strict: { port: '${env:PORT}' } }, env: { PORT: '80' } },
        [StrictConfig],
      );

      expect(issues(injector)[0]?.message).toBe(
        'Invalid input: expected number, received string Placeholder values are strings; convert them in the schema (e.g. z.coerce.number() or z.stringbool()).',
      );
    });

    it('leaves out the hint when the typed value would fail too', () => {
      const Limits = defineConfig('limits', {
        max: settings.integer(1, 100),
      });
      const Strict = defineConfig(
        'strict',
        z.object({ port: z.number().min(1) }),
      );
      const injector = setup(
        {
          values: {
            limits: { max: '${env:MAX}' },
            strict: { port: '${env:PORT}' },
          },
          env: { MAX: '0', PORT: '0' },
        },
        [Limits, Strict],
      );

      expect(issues(injector).map((issue) => issue.message)).toEqual([
        'Expected an integer from 1 to 100.',
        'Invalid input: expected number, received string',
      ]);
    });

    it('rejects two different sections with the same key', () => {
      const Other = defineConfig('http', z.unknown());
      const injector = setup({ values: {} }, [HttpConfig, Other]);

      expect(issues(injector)).toEqual([
        {
          path: 'http',
          message: 'Two different config sections are registered for "http".',
        },
      ]);
    });

    it('allows the same section to be registered twice', () => {
      const injector = setup({ values: {} }, [HttpConfig, HttpConfig]);

      expect(issues(injector)).toEqual([]);
    });
  });

  describe('files', () => {
    it('merges profile files over application, replacing lists', () => {
      const directory = writeConfig({
        'application.yaml': [
          'database:',
          '  url: postgres://localhost',
          '  pool: { max: 5 }',
          '  replicas: [a, b]',
        ].join('\n'),
        'application-prod.yml': [
          'database:',
          '  url: postgres://prod',
          '  replicas: [c]',
        ].join('\n'),
        'application-eu.json': JSON.stringify({
          database: { pool: { max: 50 } },
        }),
      });
      const injector = setup({ directory, profiles: ['prod', 'eu'] });

      expect(injector.get(DatabaseConfig)).toEqual({
        url: 'postgres://prod',
        pool: { max: 50 },
        replicas: ['c'],
      });
      expect(injector.get(ConfigService).files).toEqual([
        join(directory, 'application.yaml'),
        join(directory, 'application-prod.yml'),
        join(directory, 'application-eu.json'),
      ]);
    });

    it('reads profiles and the directory from the environment', () => {
      const directory = writeConfig({
        'application.yaml': 'http: { port: 1 }',
        'application-local.yaml': 'http: { port: 2 }',
      });
      const injector = setup({
        profiles: undefined,
        env: {
          TESSELLATION_CONFIG_DIR: directory,
          TESSELLATION_PROFILES: ' local , ',
        },
      });

      expect(injector.get(ConfigService).profiles).toEqual(['local']);
      expect(injector.get(HttpConfig)).toEqual({ port: 2 });
    });

    it('lets provided values override files', () => {
      const directory = writeConfig({
        'application.yaml': 'http: { port: 1 }',
      });
      const injector = setup({ directory, values: { http: { port: 3 } } });

      expect(injector.get(HttpConfig)).toEqual({ port: 3 });
    });

    it('treats a missing default directory as empty', () => {
      const injector = setup({ directory: undefined }, [HttpConfig]);

      expect(issues(injector)).toEqual([]);
    });

    it('requires an explicitly configured directory to exist', () => {
      const injector = setup({
        directory: join(tmpdir(), 'does-not-exist-xyz'),
      });

      expect(issues(injector)[0]?.message).toMatch(/does not exist/);
    });

    it('supports custom formats', () => {
      const properties: ConfigFormat = {
        extensions: ['.properties'],
        parse: (text) => {
          const tree: Record<string, Record<string, string>> = {};
          for (const line of text.split('\n').filter(Boolean)) {
            const [key = '', value = ''] = line.split('=');
            const [section = '', name = ''] = key.split('.');
            tree[section] = { ...tree[section], [name]: value };
          }
          return tree;
        },
      };
      const directory = writeConfig({
        'application.properties': 'database.url=postgres://props\nhttp.port=81',
      });
      const injector = setup(
        { directory },
        [DatabaseConfig, HttpConfig],
        [provideConfigFormat(properties)],
      );

      expect(injector.get(DatabaseConfig).url).toBe('postgres://props');
      expect(injector.get(HttpConfig).port).toBe(81);
    });

    it('rejects files with no registered format', () => {
      const directory = writeConfig({ 'application.toml': 'x = 1' });

      expect(issues(setup({ directory }, [HttpConfig]))).toEqual([
        {
          path: '',
          message:
            'No config format is registered for ".toml" files. Register one with provideConfigFormat().',
          source: join(directory, 'application.toml'),
        },
      ]);
    });

    it('rejects several files for the same name', () => {
      const directory = writeConfig({
        'application.yaml': '',
        'application.json': '{}',
      });

      expect(issues(setup({ directory }))[0]?.message).toBe(
        'Found several config files for "application": application.json, application.yaml. Keep only one.',
      );
    });

    it('reports parse errors with the file', () => {
      const directory = writeConfig({ 'application.json': '{ nope' });
      const [issue] = issues(setup({ directory }));

      expect(issue.message).toMatch(/^Could not parse: /);
      expect(issue.source).toBe(join(directory, 'application.json'));
    });

    it('rejects files that are not a mapping', () => {
      const directory = writeConfig({ 'application.yaml': '- a\n- b' });

      expect(issues(setup({ directory }))[0]?.message).toBe(
        'Expected a mapping at the top level.',
      );
    });

    it('treats an empty file as empty configuration', () => {
      const directory = writeConfig({ 'application.yaml': '# nothing yet' });

      expect(issues(setup({ directory }, [HttpConfig]))).toEqual([]);
    });

    it('rejects __proto__ keys', () => {
      const directory = writeConfig({
        'application.json': '{ "http": { "__proto__": { "polluted": true } } }',
      });

      expect(issues(setup({ directory }))[0]?.message).toBe(
        'The key "__proto__" is not allowed.',
      );
      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    });

    it('rejects invalid profile names', () => {
      const injector = setup({ profiles: ['../etc'] });

      expect(issues(injector)[0]?.message).toBe(
        'Invalid profile name "../etc". Use letters, digits, ".", "_" and "-".',
      );
    });
  });

  describe('placeholders', () => {
    const Values = defineConfig('values', z.record(z.string(), z.unknown()));

    function resolve(
      values: Record<string, unknown>,
      env: Record<string, string> = {},
    ): unknown {
      return setup({ values: { values }, env }, [Values]).get(Values);
    }

    function resolveIssues(
      values: Record<string, unknown>,
      env: Record<string, string> = {},
    ): string[] {
      return issues(setup({ values: { values }, env }, [Values])).map(
        (issue) => `${issue.path}: ${issue.message}`,
      );
    }

    it('reads environment variables, always as strings', () => {
      expect(
        resolve(
          { port: '${env:PORT}', url: 'http://${env:HOST}:${env:PORT}/' },
          { PORT: '80', HOST: 'example.com' },
        ),
      ).toEqual({ port: '80', url: 'http://example.com:80/' });
    });

    it('uses defaults for missing values, including nested placeholders', () => {
      expect(
        resolve(
          {
            port: '${env:PORT:-8080}',
            url: '${env:URL:-postgres://${env:HOST:-localhost}:5432}',
            empty: '${env:EMPTY:-}',
          },
          { HOST: 'db' },
        ),
      ).toEqual({ port: '8080', url: 'postgres://db:5432', empty: '' });
    });

    describe('that may stay empty', () => {
      const FilesConfig = defineConfig('files', {
        backend: settings.string().default('disk'),
        keyId: settings.string(/^\S+$/, 'a key id'),
        timeout: settings.duration().default('5s'),
        limits: settings.nested({ max: settings.integer(1).default(10) }),
      });
      const blank = {
        backend: '${env:BACKEND:-}',
        keyId: '${env:KEY_ID:-}',
        timeout: '${env:TIMEOUT:-}',
        limits: { max: '${env:LEGACY_MAX:-${env:MAX:-}}' },
      };

      it('count as not set where the setting cannot be empty', () => {
        const read = (env: Record<string, string>): unknown =>
          setup({ values: { files: blank }, env }, [FilesConfig]).get(
            FilesConfig,
          );

        expect(read({})).toEqual({
          backend: '',
          timeout: 5000,
          limits: { max: 10 },
        });
        expect(read({ KEY_ID: '', TIMEOUT: '1s', MAX: '3' })).toEqual({
          backend: '',
          timeout: 1000,
          limits: { max: 3 },
        });
      });

      it('work with any schema', () => {
        const Section = defineConfig(
          'files',
          z.object({
            keyId: z.string().min(1).optional(),
            url: z.url().default('https://files.test'),
          }),
        );
        const values = { files: { keyId: '${env:A:-}', url: '${env:B:-}' } };

        expect(setup({ values }, [Section]).get(Section)).toEqual({
          url: 'https://files.test',
        });
      });

      it('leave the value of the layers beneath', () => {
        const directory = writeConfig({
          'application.json': JSON.stringify({
            files: {
              timeout: '${env:SLOW:-7s}',
              limits: { max: '${env:X:-}' },
            },
          }),
          'application-prod.json': JSON.stringify({ files: blank }),
        });
        const injector = Injector.create({
          providers: [
            provideConfigOptions({ directory, profiles: ['prod'], env: {} }),
            provideConfig(FilesConfig, { keyId: 'code', limits: { max: 4 } }),
          ],
        });

        expect(injector.get(FilesConfig)).toEqual({
          backend: '',
          keyId: 'code',
          timeout: 7000,
          limits: { max: 4 },
        });
      });

      it('are missing where the setting is required', () => {
        const Section = defineConfig('files', {
          keyId: settings.string(/^\S+$/, 'a key id').required(),
        });
        const values = { files: { keyId: '${env:KEY_ID:-}' } };

        expect(issues(setup({ values }, [Section]))).toMatchObject([
          { path: 'files.keyId', message: 'Expected a value.' },
        ]);
      });

      it.each([
        ['a variable that is empty without that', '${env:KEY_ID}'],
        ['another default', '${env:KEY_ID:-none}'],
        ['text', ''],
      ])('do not excuse %s', (_label, keyId) => {
        const injector = setup(
          { values: { files: { keyId } }, env: { KEY_ID: '' } },
          [FilesConfig],
        );

        expect(issues(injector)).toMatchObject([
          { path: 'files.keyId', message: 'Expected a key id.' },
        ]);
      });
    });

    it('reports missing environment variables', () => {
      expect(resolveIssues({ url: '${env:DATABASE_URL}' })).toEqual([
        'values.url: Environment variable DATABASE_URL is not set.',
      ]);
    });

    it('reads files without the trailing newline', () => {
      const directory = writeConfig({ password: 's3cret\n' });

      expect(
        resolve({ password: `\${file:${join(directory, 'password')}}` }),
      ).toEqual({ password: 's3cret' });
    });

    it('reports missing files and uses file defaults', () => {
      expect(
        resolve({ password: '${file:/does/not/exist:-fallback}' }),
      ).toEqual({ password: 'fallback' });
      expect(resolveIssues({ password: '${file:/does/not/exist}' })).toEqual([
        'values.password: File /does/not/exist does not exist.',
      ]);
    });

    it('references other values, keeping their type when used alone', () => {
      expect(
        resolve({
          port: 8080,
          servers: [{ host: 'a' }],
          copy: '${values.port}',
          url: 'http://${values.servers.0.host}:${values.port}',
          nested: { deep: '${values.copy}' },
          tree: '${values.servers}',
        }),
      ).toEqual({
        port: 8080,
        servers: [{ host: 'a' }],
        copy: 8080,
        url: 'http://a:8080',
        nested: { deep: 8080 },
        tree: [{ host: 'a' }],
      });
    });

    it('resolves placeholders inside referenced values', () => {
      expect(
        resolve(
          { host: '${env:HOST}', url: 'https://${values.host}' },
          { HOST: 'example.com' },
        ),
      ).toMatchObject({ url: 'https://example.com' });
    });

    it('reports missing references and uses reference defaults', () => {
      expect(resolve({ a: '${values.missing:-x}' })).toEqual({ a: 'x' });
      expect(resolveIssues({ a: '${values.missing}' })).toEqual([
        'values.a: Referenced value values.missing is not set.',
      ]);
    });

    it('detects circular references', () => {
      expect(resolveIssues({ a: '${values.b}', b: '${values.a}' })).toContain(
        'values.b: Circular reference to values.a.',
      );
      expect(resolveIssues({ self: { x: '${values.self}' } })).toEqual([
        'values.self.x: Circular reference to values.self.',
      ]);
    });

    it('rejects inserting a mapping into text', () => {
      expect(resolveIssues({ obj: { a: 1 }, text: 'x ${values.obj}' })).toEqual(
        [
          'values.text: ${values.obj} is a mapping and cannot be inserted into text.',
        ],
      );
    });

    it('supports $${ for a literal ${', () => {
      expect(resolve({ text: 'cost: $${amount}' })).toEqual({
        text: 'cost: ${amount}',
      });
    });

    it('reports malformed placeholders', () => {
      expect(
        resolveIssues({ a: '${env:X', b: '${}', c: '${env:not-valid}' }),
      ).toEqual([
        'values.a: Unclosed placeholder in "${env:X".',
        'values.b: Empty placeholder "${}".',
        'values.c: Invalid environment variable name "not-valid".',
      ]);
    });

    it('does not report schema errors for values that failed to resolve', () => {
      const injector = setup({ values: { database: { url: '${env:NOPE}' } } }, [
        DatabaseConfig,
      ]);

      expect(issues(injector)).toEqual([
        {
          path: 'database.url',
          message: 'Environment variable NOPE is not set.',
          source: 'provided values',
        },
      ]);
    });
  });
});

describe('an unregistered config section', () => {
  it('says to register it with provideConfig()', () => {
    const Search = defineConfig('search', z.object({ url: z.string() }));

    expect(() => Injector.create().get(Search)).toThrow(
      'Register the "search" section with provideConfig() in providers',
    );
  });

  it('names the call that registers it, when its definition gives one', () => {
    const Search = defineConfig('search', z.object({ url: z.string() }), {
      registeredBy: 'provideSearch()',
    });

    expect(() => Injector.create().get(Search)).toThrow(
      'Add provideSearch() to providers: it registers the "search" section.',
    );
  });
});

describe('config files that are not configuration', () => {
  it('ignores notes and backups next to the config file', () => {
    const directory = writeConfig({
      'application.yaml': 'database:\n  url: postgres://localhost/app\n',
      'application.md': '# Notes',
      'application.yaml.bak': 'database: {}',
      'application.orig': 'x',
    });
    const config = setup({ directory }, [DatabaseConfig]).get(ConfigService);

    expect(config.section(DatabaseConfig).url).toBe('postgres://localhost/app');
    expect(config.files).toHaveLength(1);
  });

  it('still reports a known config format nobody registered', () => {
    const directory = writeConfig({ 'application.toml': 'x = 1' });
    expect(() =>
      setup({ directory }, [DatabaseConfig]).get(ConfigService).validate([]),
    ).toThrow('No config format is registered for ".toml" files');
  });
});

describe('readConfigSection', () => {
  it('reads one section from the config files, ignoring the others', () => {
    const directory = mkdtempSync(join(tmpdir(), 'read-section-'));
    try {
      writeFileSync(
        join(directory, 'application.yaml'),
        'search:\n  url: ${env:SEARCH_URL}\nunrelated:\n  anything: true\n',
      );
      writeFileSync(
        join(directory, 'application-local.yaml'),
        'search:\n  timeout: 9s\n',
      );
      const Search = defineConfig('search', {
        url: settings.string(),
        timeout: settings.duration().default('5s'),
      });

      expect(
        readConfigSection(Search, {
          directory,
          profiles: ['local'],
          env: { SEARCH_URL: 'http://search' },
        }),
      ).toEqual({ url: 'http://search', timeout: 9000 });
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
});
