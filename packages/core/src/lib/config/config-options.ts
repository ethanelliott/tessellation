import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

export interface ConfigOptions {
  /**
   * Directory of `application.<ext>` and `application-<profile>.<ext>`.
   * Defaults to `TESSELLATION_CONFIG_DIR`, then `./config`. `null` reads no files.
   */
  directory?: string | null;
  /** Active profiles, lowest precedence first. Defaults to `TESSELLATION_PROFILES`. */
  profiles?: readonly string[];
  /** Values merged on top of every file. */
  values?: Record<string, unknown>;
  /** Environment for `${env:...}` placeholders. Defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
}

/** Values given in code for one section, merged beneath every config file. */
export interface ConfigLayer {
  readonly key: string;
  readonly values: Readonly<Record<string, unknown>>;
}

export const CONFIG_LAYERS = new InjectionToken<ConfigLayer[]>('CONFIG_LAYERS');

export const TEST_CONFIG_LAYERS = new InjectionToken<ConfigLayer[]>(
  'TEST_CONFIG_LAYERS',
);

export const TEST_MODE = new InjectionToken<boolean>('TEST_MODE', {
  factory: () => false,
});

export const CONFIG_OPTIONS = new InjectionToken<ConfigOptions>(
  'CONFIG_OPTIONS',
  { factory: () => ({}) },
);

/** Configures where and how configuration is loaded. */
export function provideConfigOptions(options: ConfigOptions): Provider {
  return provide(CONFIG_OPTIONS, { useValue: options });
}

/** Uses `values` as the whole configuration, with no files or profiles. */
export function provideConfigValues(values: Record<string, unknown>): Provider {
  return provideConfigOptions({ directory: null, profiles: [], values });
}
