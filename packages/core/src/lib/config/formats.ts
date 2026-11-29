import { parse as parseYaml } from 'yaml';

import { provide } from '../di/provide.js';
import type { Provider } from '../di/provider.js';
import { InjectionToken } from '../di/token.js';

/**
 * Parses config files with the given extensions. `parse` returns the file's
 * contents as plain data (a mapping at the top level) or throws.
 */
export interface ConfigFormat {
  /** File extensions including the dot, such as `.toml`. */
  readonly extensions: readonly string[];
  readonly parse: (text: string) => unknown;
}

export const YAML_FORMAT: ConfigFormat = {
  extensions: ['.yaml', '.yml'],
  parse: (text) => parseYaml(text),
};

export const JSON_FORMAT: ConfigFormat = {
  extensions: ['.json'],
  parse: (text) => JSON.parse(text) as unknown,
};

export const CONFIG_FORMATS = new InjectionToken<ConfigFormat[]>(
  'CONFIG_FORMATS',
);

/**
 * Adds support for another config file format. A format registered for an
 * extension that is already handled replaces the earlier one.
 *
 * ```ts
 * import { parse } from 'smol-toml';
 * provideConfigFormat({ extensions: ['.toml'], parse })
 * ```
 */
export function provideConfigFormat(format: ConfigFormat): Provider {
  for (const extension of format.extensions) {
    if (!/^\.[\w.-]+$/.test(extension)) {
      throw new Error(
        `Config format extensions must start with a dot, got "${extension}".`,
      );
    }
  }

  return provide(CONFIG_FORMATS, { useValue: format, multi: true });
}

/** Maps lowercase extensions to formats; later formats win. */
export function formatsByExtension(
  custom: readonly ConfigFormat[],
): Map<string, ConfigFormat> {
  const formats = new Map<string, ConfigFormat>();

  for (const format of [YAML_FORMAT, JSON_FORMAT, ...custom]) {
    for (const extension of format.extensions) {
      formats.set(extension.toLowerCase(), format);
    }
  }

  return formats;
}
