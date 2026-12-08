import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { isPlainObject } from '../util/objects.js';
import { CONFIG_LAYERS, TEST_CONFIG_LAYERS } from './config-options.js';
import { ConfigService } from './config-service.js';
import {
  type Settings,
  type SettingsInput,
  settingsSchema,
  type Shape,
} from './settings-schema.js';
import type {
  InferSchemaInput,
  InferSchemaOutput,
  StandardSchemaV1,
} from './standard-schema.js';

/**
 * A top-level config section. Inject it to get its validated value. `In` is
 * what code may pass for it with `provideConfig()`.
 */
export class ConfigSection<T, In = unknown> extends InjectionToken<T> {
  constructor(
    readonly key: string,
    readonly schema: StandardSchemaV1<In, T>,
    options: ConfigSectionOptions = {},
  ) {
    super(`config section "${key}"`, {
      hint:
        options.registeredBy === undefined
          ? `Register the "${key}" section with provideConfig() in providers, so it is validated on start.`
          : `Add ${options.registeredBy} to providers: it registers the "${key}" section.`,
    });
  }
}

/** Options for `defineConfig()`. */
export interface ConfigSectionOptions {
  /**
   * The call that registers the section, such as `'provideHttp()'`. A missing
   * section's error then names it instead of `provideConfig()`.
   */
  readonly registeredBy?: string;
}

/** Values code may give a section: any part of its input, nested keys included. */
export type ConfigValues<Section> =
  Section extends ConfigSection<unknown, infer In> ? DeepPartial<In> : never;

type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/** The config sections the application uses. */
export const CONFIG_SECTIONS = new InjectionToken<ConfigSection<unknown>[]>(
  'CONFIG_SECTIONS',
);

/**
 * Defines a config section from its top-level key and its settings, or any
 * synchronous Standard Schema such as a Zod schema. A missing or empty
 * section is validated as `{}`, so the schema's defaults fill it in.
 *
 * ```ts
 * export const SearchConfig = defineConfig('search', {
 *   url: settings.string(/^https?:\/\//, 'an http(s) URL'),
 *   timeout: settings.duration().default('5s'),
 * });
 * export const DatabaseConfig = defineConfig('database', z.object({ url: z.url() }));
 * ```
 */
export function defineConfig<S extends Shape>(
  key: string,
  shape: S,
  options?: ConfigSectionOptions,
): ConfigSection<Settings<S>, SettingsInput<S>>;
export function defineConfig<Schema extends StandardSchemaV1>(
  key: string,
  schema: Schema,
  options?: ConfigSectionOptions,
): ConfigSection<InferSchemaOutput<Schema>, InferSchemaInput<Schema>>;
export function defineConfig(
  key: string,
  definition: Shape | StandardSchemaV1,
  options?: ConfigSectionOptions,
): ConfigSection<unknown> {
  if (!/^[A-Za-z][\w-]*$/.test(key)) {
    throw new Error(
      `Invalid config section key "${key}". Use letters, digits, "_" and "-", starting with a letter.`,
    );
  }

  return new ConfigSection(
    key,
    isStandardSchema(definition) ? definition : settingsSchema(definition),
    options,
  );
}

/**
 * Registers a config section, validated with the others before the
 * application starts. `values` are defaults from code: config files,
 * placeholders and `provideConfigValues()` override them key by key.
 *
 * ```ts
 * provideConfig(SearchConfig, { timeout: '10s' })
 * ```
 */
export function provideConfig<T, In>(
  section: ConfigSection<T, In>,
  values?: ConfigValues<ConfigSection<T, In>>,
): Provider[] {
  if (values instanceof ConfigSection) {
    throw new TypeError(
      `provideConfig() takes one section and its values; register "${values.key}" with its own provideConfig().`,
    );
  }
  return [
    provide(section, {
      useFactory: () => inject(ConfigService).section(section),
    }),
    provide(CONFIG_SECTIONS, { useValue: section, multi: true }),
    ...(values === undefined
      ? []
      : [
          provide(CONFIG_LAYERS, {
            useValue: { key: section.key, values: toRecord(values) },
            multi: true,
          }),
        ]),
  ];
}

/**
 * Values for a config section that apply only in an application made by
 * `createTestApplication()`: above the defaults from code and beneath the
 * test's own `config`. A package uses it to keep tests off real resources.
 *
 * ```ts
 * provideTestConfig(HttpConfig, { transport: 'none' })
 * ```
 */
export function provideTestConfig<T, In>(
  section: ConfigSection<T, In>,
  values: ConfigValues<ConfigSection<T, In>>,
): Provider {
  return provide(TEST_CONFIG_LAYERS, {
    useValue: { key: section.key, values: toRecord(values) },
    multi: true,
  });
}

export function defaultsOf<T>(section: ConfigSection<T>): T {
  const result = section.schema['~standard'].validate({});
  if (result instanceof Promise || result.issues !== undefined) {
    throw new Error(`Config section "${section.key}" has no defaults.`);
  }
  return result.value;
}

function toRecord(values: unknown): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(isPlainObject(values) ? values : {}).filter(
      ([, value]) => value !== undefined,
    ),
  );
}

function isStandardSchema(
  definition: Shape | StandardSchemaV1,
): definition is StandardSchemaV1 {
  return '~standard' in definition;
}
