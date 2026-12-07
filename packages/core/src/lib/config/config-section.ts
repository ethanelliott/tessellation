import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { isPlainObject } from '../util/objects.js';
import { CONFIG_LAYERS } from './config-options.js';
import { ConfigService } from './config-service.js';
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
  ) {
    super(`config section "${key}"`);
  }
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
 * Defines a config section from its top-level key and a synchronous Standard
 * Schema, such as `settings.schema()` or a Zod schema.
 *
 * ```ts
 * export const DatabaseConfig = defineConfig('database', z.object({ url: z.url() }));
 * ```
 */
export function defineConfig<Schema extends StandardSchemaV1>(
  key: string,
  schema: Schema,
): ConfigSection<InferSchemaOutput<Schema>, InferSchemaInput<Schema>> {
  if (!/^[A-Za-z][\w-]*$/.test(key)) {
    throw new Error(
      `Invalid config section key "${key}". Use letters, digits, "_" and "-", starting with a letter.`,
    );
  }

  return new ConfigSection(key, schema);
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

export function defaultsOf<T>(section: ConfigSection<T>): T {
  const result = section.schema['~standard'].validate(undefined);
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
