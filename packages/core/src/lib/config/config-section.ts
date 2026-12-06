import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { ConfigService } from './config-service.js';
import type { InferSchemaOutput, StandardSchemaV1 } from './standard-schema.js';

/** A top-level config section. Inject it to get its validated value. */
export class ConfigSection<T> extends InjectionToken<T> {
  constructor(
    readonly key: string,
    readonly schema: StandardSchemaV1<unknown, T>,
  ) {
    super(`config section "${key}"`);
  }
}

/** The config sections the application uses. */
export const CONFIG_SECTIONS = new InjectionToken<ConfigSection<unknown>[]>(
  'CONFIG_SECTIONS',
);

/**
 * Defines a config section from its top-level key and a synchronous Standard
 * Schema, such as a Zod schema.
 *
 * ```ts
 * export const DatabaseConfig = defineConfig('database', z.object({ url: z.url() }));
 * ```
 */
export function defineConfig<Schema extends StandardSchemaV1>(
  key: string,
  schema: Schema,
): ConfigSection<InferSchemaOutput<Schema>> {
  if (!/^[A-Za-z][\w-]*$/.test(key)) {
    throw new Error(
      `Invalid config section key "${key}". Use letters, digits, "_" and "-", starting with a letter.`,
    );
  }

  return new ConfigSection(
    key,
    schema as StandardSchemaV1<unknown, InferSchemaOutput<Schema>>,
  );
}

/** Registers config sections, validated together before the application starts. */
export function provideConfig(
  ...sections: readonly ConfigSection<unknown>[]
): Provider[] {
  return sections.flatMap((section) => [
    provide(section, {
      useFactory: () => inject(ConfigService).section(section),
    }),
    provide(CONFIG_SECTIONS, { useValue: section, multi: true }),
  ]);
}
