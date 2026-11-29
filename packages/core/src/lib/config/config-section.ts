import { inject } from '../di/inject.js';
import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';
import { ConfigService } from './config-service.js';
import type { InferSchemaOutput, StandardSchemaV1 } from './standard-schema.js';

/**
 * A top-level section of the configuration, validated by a schema. Inject it
 * to get the validated value of that section only.
 */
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
 * Defines a config section: the top-level key it reads and the schema that
 * validates it. Any Standard Schema works, such as a Zod schema. Schemas
 * must validate synchronously.
 *
 * ```ts
 * export const DatabaseConfig = defineConfig('database', z.object({
 *   url: z.url(),
 *   pool: z.object({ max: z.coerce.number().int().default(10) }).default({}),
 * }));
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

/**
 * Registers config sections so they can be injected. Every registered section
 * is validated before the application starts, all problems are reported
 * together, and top-level keys no section claims are reported as unknown.
 */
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
