import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  type ConfigError,
  createApplication,
  defineConfig,
  inject,
  onStart,
  provideConfig,
  provideConfigValues,
  type Provider,
  settings,
} from '../../index.js';
import { settingsSchema } from './settings-schema.js';

interface Outcome {
  value?: unknown;
  issues?: { message: string; path?: unknown[] }[];
}

function validate(
  schema: ReturnType<typeof settingsSchema>,
  value: unknown,
): Outcome {
  return schema['~standard'].validate(value) as Outcome;
}

describe('settings', () => {
  const schema = settingsSchema({
    tags: settings.list(settings.string()),
    ports: settings.list(settings.integer(1, 65_535)),
    limit: settings.size(),
    enabled: settings.boolean(),
    nested: settings.nested({ timeout: settings.duration() }),
  });

  it('parses lists from arrays and comma-separated text', () => {
    expect(
      validate(schema, { tags: ['a', 'b'], ports: '80, 443,' }).value,
    ).toEqual({
      tags: ['a', 'b'],
      ports: [80, 443],
    });
    expect(validate(schema, { tags: '' }).value).toEqual({ tags: [] });
  });

  it('parses sizes, booleans and nested settings', () => {
    expect(
      validate(schema, {
        limit: '1.5kb',
        enabled: 'false',
        nested: { timeout: '2s' },
      }).value,
    ).toEqual({ limit: 1536, enabled: false, nested: { timeout: 2000 } });
    expect(validate(schema, { limit: 10, enabled: true }).value).toEqual({
      limit: 10,
      enabled: true,
    });
  });

  it('reports problems with their full path', () => {
    expect(
      validate(schema, {
        ports: [80, 'x'],
        limit: '1tb',
        enabled: 'yes',
        nested: { timeout: 'soon', other: 1 },
      }).issues,
    ).toEqual([
      { message: 'Expected an integer from 1 to 65535.', path: ['ports', 1] },
      {
        message: 'Expected a size such as 1024, "64kb" or "1mb".',
        path: ['limit'],
      },
      { message: 'Expected true or false.', path: ['enabled'] },
      {
        message: 'Expected a duration such as 5000, "500ms", "5s" or "1m".',
        path: ['nested', 'timeout'],
      },
      { message: 'Unknown key.', path: ['nested', 'other'] },
    ]);
    expect(validate(schema, { tags: 5 }).issues?.[0]?.message).toBe(
      'Expected a list, or comma-separated text.',
    );
  });

  it('parses secrets that print as redacted, without repeating them in errors', () => {
    const secrets = settingsSchema({
      password: settings.secret(),
      url: settings.secret(/^redis:\/\//, 'a redis:// URL'),
      fallback: settings.secret().default('dev-only'),
    });

    const parsed = validate(secrets, { password: 'hunter2' }).value as {
      password: settings.Secret;
      fallback: settings.Secret;
    };
    expect(parsed.password.reveal()).toBe('hunter2');
    expect(parsed.fallback.reveal()).toBe('dev-only');
    expect(JSON.stringify(parsed)).toBe(
      '{"password":"[Redacted]","fallback":"[Redacted]"}',
    );
    expect(String(parsed.password)).toBe('[Redacted]');

    const failed = validate(secrets, { url: 'http://user:hunter2@host' });
    expect(failed.issues).toEqual([
      { message: 'Expected a redis:// URL.', path: ['url'] },
    ]);
    expectTypeOf<
      settings.Settings<{ password: ReturnType<typeof settings.secret> }>
    >().toEqualTypeOf<{ password?: settings.Secret }>();
  });

  it('rejects keys named like Object.prototype members', () => {
    expect(validate(schema, { toString: 'x' }).issues).toEqual([
      { message: 'Unknown key.', path: ['toString'] },
    ]);
  });

  describe('options from code', () => {
    it('converts durations and sizes, naming the option when one is invalid', () => {
      expect(settings.toMilliseconds('1.5s', 'timeout')).toBe(1500);
      expect(settings.toMilliseconds(250, 'timeout')).toBe(250);
      expect(settings.toMilliseconds(Infinity, 'timeout')).toBe(Infinity);
      expect(settings.toBytes('64kb', 'limit')).toBe(65_536);
      expect(() =>
        settings.toMilliseconds('5 min' as never, 'proxy() timeout'),
      ).toThrow(
        'Invalid proxy() timeout "5 min": use milliseconds or a duration such as "5s".',
      );
      expect(() => settings.toBytes(-1, 'upload() limit')).toThrow(
        'Invalid upload() limit -1: use bytes or a size such as "64kb".',
      );
    });
  });

  describe('defaults', () => {
    const withDefaults = settingsSchema({
      url: settings.string(),
      timeout: settings.duration().default('5s'),
      retry: settings
        .nested({
          attempts: settings.integer(0, 10).default(3),
          backoff: settings.duration(),
        })
        .default({}),
      tags: settings.list(settings.string()).default(['a']),
    });

    it('fills in missing settings, nested ones included', () => {
      expect(validate(withDefaults, undefined).value).toEqual({
        timeout: 5000,
        retry: { attempts: 3 },
        tags: ['a'],
      });
      expect(
        validate(withDefaults, { timeout: 10, retry: { backoff: '1s' } }).value,
      ).toEqual({
        timeout: 10,
        retry: { attempts: 3, backoff: 1000 },
        tags: ['a'],
      });
    });

    it('gives each section its own copy of a default', () => {
      const first = validate(withDefaults, {}).value as { tags: string[] };
      first.tags.push('changed');

      expect(validate(withDefaults, {}).value).toMatchObject({ tags: ['a'] });
    });

    it('types settings with a default as always present', () => {
      type Parsed = settings.Settings<{
        url: ReturnType<typeof settings.string>;
        timeout: ReturnType<ReturnType<typeof settings.duration>['default']>;
      }>;

      expectTypeOf<Parsed>().toEqualTypeOf<{
        timeout: number;
        url?: string;
      }>();
      expect(settings.duration().default('5s').hasDefault).toBe(true);
    });

    it('refuses an invalid default', () => {
      expect(() => settings.integer(1, 10).default(0)).toThrow(
        'Invalid default 0: Expected an integer from 1 to 10.',
      );
    });
  });

  describe('numbers', () => {
    const problemOf = (
      setting: ReturnType<typeof settings.number>,
      value: unknown,
    ): string | undefined =>
      validate(settingsSchema({ setting }), { setting: value }).issues?.[0]
        ?.message;

    it('takes any whole number without bounds', () => {
      const schema = settingsSchema({ retries: settings.integer() });

      expect(validate(schema, { retries: '-12' }).value).toEqual({
        retries: -12,
      });
      expect(problemOf(settings.integer(), 1.5)).toBe('Expected an integer.');
    });

    it('takes fractions', () => {
      const schema = settingsSchema({ share: settings.number(0, 1) });

      expect(validate(schema, { share: '0.25' }).value).toEqual({
        share: 0.25,
      });
      expect(problemOf(settings.number(), ' ')).toBe('Expected a number.');
    });

    it('names the bounds it has', () => {
      expect(problemOf(settings.number(0, 1), 2)).toBe(
        'Expected a number from 0 to 1.',
      );
      expect(problemOf(settings.integer(1), 0)).toBe(
        'Expected an integer of 1 or more.',
      );
      expect(problemOf(settings.integer(undefined, 5), 6)).toBe(
        'Expected an integer of 5 or less.',
      );
    });
  });

  describe('required settings', () => {
    const AuthConfig = defineConfig('auth', {
      issuer: settings.string().required(),
      audience: settings.string(/^\w+$/, 'a word').required(),
      key: settings.secret().required(),
      limits: settings.nested({ max: settings.integer(1, 10).required() }),
    });
    const start = async (auth: Record<string, unknown>): Promise<unknown> => {
      const app = createApplication({
        providers: [provideConfig(AuthConfig), provideConfigValues({ auth })],
      });
      await app.start();
      const parsed = app.get(AuthConfig);
      await app.stop();
      return parsed;
    };

    it('are reported together when they are missing', async () => {
      await expect(
        start({ audience: 'not one', limits: {} }),
      ).rejects.toMatchObject({
        issues: [
          { path: 'auth.audience', message: 'Expected a word.' },
          { path: 'auth.limits.max', message: 'Expected a value.' },
          { path: 'auth.issuer', message: 'Expected a value.' },
          { path: 'auth.key', message: 'Expected a value.' },
        ],
      });
    });

    it('are parsed like others, and leave optional ones around them out', async () => {
      await expect(
        start({ issuer: 'https://id.test', audience: 'app', key: 'k' }),
      ).resolves.toEqual({
        issuer: 'https://id.test',
        audience: 'app',
        key: new settings.Secret('k'),
      });
    });

    it('can come from code', async () => {
      const One = defineConfig('one', { a: settings.string().required() });
      const app = createApplication({
        providers: [provideConfig(One, { a: 'code' }), provideConfigValues({})],
      });
      await app.start();

      expect(app.get(One).a).toBe('code');
      await app.stop();
    });

    it('have the last word over a default, and the other way round', () => {
      const setting = settings.string();
      const twice = settingsSchema({
        required: setting.default('x').required(),
        defaulted: setting.required().default('x'),
      });

      expect(validate(twice, {}).issues).toEqual([
        { message: 'Expected a value.', path: ['required'] },
      ]);
      expect(validate(twice, { required: 'a' }).value).toEqual({
        required: 'a',
        defaulted: 'x',
      });
    });

    it('are typed as always present', () => {
      const setting = settings.integer(1, 10);
      const required = setting.required();
      expectTypeOf<
        settings.Settings<{ max: typeof required; min: typeof setting }>
      >().toEqualTypeOf<{ max: number; min?: number }>();
      expectTypeOf<
        settings.SettingsInput<{ max: typeof required }>
      >().toEqualTypeOf<{ max?: number }>();
      expect(required.isRequired).toBe(true);
      expect(setting.isRequired).toBe(false);
    });
  });

  describe('values from code', () => {
    const SearchConfig = defineConfig(
      'search',
      settingsSchema({
        url: settings.string(),
        timeout: settings.duration().default('5s'),
        retries: settings.integer(0, 5).default(1),
      }),
    );

    async function search(providers: Provider[]): Promise<unknown> {
      let seen: unknown;
      const app = createApplication({
        providers: [
          ...providers,
          onStart(() => {
            seen = inject(SearchConfig);
          }),
        ],
      });
      await app.start();
      await app.stop();
      return seen;
    }

    it('sit beneath the configuration, key by key', async () => {
      expect(
        await search([
          provideConfig(SearchConfig, { url: 'code', timeout: '1m' }),
          provideConfigValues({ search: { timeout: '2s' } }),
        ]),
      ).toEqual({ url: 'code', timeout: 2000, retries: 1 });
    });

    it('are validated, naming the code as their source', async () => {
      const app = createApplication({
        providers: [
          provideConfigValues({}),
          // @ts-expect-error -- extra is not a setting of the section.
          provideConfig(SearchConfig, { retries: 9, extra: true }),
        ],
      });

      const error = (await app
        .start()
        .catch((caughtError: unknown) => caughtError)) as ConfigError;

      expect(error.issues).toEqual([
        {
          path: 'search.retries',
          message: 'Expected an integer from 0 to 5.',
          source: 'code',
        },
        { path: 'search.extra', message: 'Unknown key.', source: 'code' },
      ]);
    });

    it('take one section per call', () => {
      const Other = defineConfig('other', settingsSchema({}));

      expect(() =>
        // @ts-expect-error -- a second section is not values.
        provideConfig(SearchConfig, Other),
      ).toThrow(
        'provideConfig() takes one section and its values; register "other" with its own provideConfig().',
      );
    });
  });
});
