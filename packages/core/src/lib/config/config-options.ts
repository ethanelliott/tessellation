import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

export interface ConfigOptions {
  /**
   * Directory containing `application.<ext>` and
   * `application-<profile>.<ext>`. Defaults to the `TESSELLATION_CONFIG_DIR`
   * environment variable, then `./config`. A directory given here or in the
   * environment must exist; the default may be absent. `null` reads no files.
   */
  directory?: string | null;
  /**
   * Active profiles, lowest precedence first. Defaults to the comma-separated
   * `TESSELLATION_PROFILES` environment variable.
   */
  profiles?: readonly string[];
  /** Values merged on top of every file. Useful in tests. */
  values?: Record<string, unknown>;
  /**
   * Environment used for `${env:...}` placeholders and the variables above.
   * Defaults to `process.env`.
   */
  env?: Readonly<Record<string, string | undefined>>;
}

export const CONFIG_OPTIONS = new InjectionToken<ConfigOptions>(
  'CONFIG_OPTIONS',
  { factory: () => ({}) },
);

/** Configures where and how configuration is loaded. */
export function provideConfigOptions(options: ConfigOptions): Provider {
  return provide(CONFIG_OPTIONS, { useValue: options });
}

/**
 * Uses `values` as the whole configuration, with no files and no profiles.
 * Intended for tests.
 */
export function provideConfigValues(values: Record<string, unknown>): Provider {
  return provideConfigOptions({ directory: null, profiles: [], values });
}
