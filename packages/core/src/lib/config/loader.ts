import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

import {
  type ConfigIssue,
  type ConfigPath,
  formatPath,
  pathKey,
} from './config-error.js';
import type { ConfigFormat } from './formats.js';

export type ConfigTree = Record<string, unknown>;

/**
 * Extensions of common config formats. A file with one of these is reported
 * when no format is registered for it, rather than silently ignored.
 */
const CONFIG_EXTENSIONS = new Set([
  '.toml',
  '.json5',
  '.jsonc',
  '.ini',
  '.properties',
  '.hcl',
  '.xml',
]);

export interface LoadOptions {
  /** Directory to read, or null for no files. */
  directory: string | null;
  /** Whether the directory was configured explicitly (so it must exist). */
  directoryRequired: boolean;
  profiles: readonly string[];
  values: ConfigTree | undefined;
  formats: Map<string, ConfigFormat>;
}

export interface LoadedConfig {
  tree: ConfigTree;
  /** Source of each value that was set, keyed by `pathKey`. */
  origins: Map<string, string>;
  /** Files that were loaded, in order. */
  files: string[];
  issues: ConfigIssue[];
}

/**
 * Reads `application.<ext>` and then `application-<profile>.<ext>` for each
 * profile, merging each on top of the previous, then merges `values` on top.
 * Mappings merge recursively; everything else, including lists, is replaced.
 */
export function loadConfig(options: LoadOptions): LoadedConfig {
  const loaded: LoadedConfig = {
    tree: {},
    origins: new Map(),
    files: [],
    issues: [],
  };

  if (options.directory !== null) {
    loadFiles(options.directory, options, loaded);
  }

  if (options.values !== undefined) {
    merge(loaded.tree, options.values, [], 'provided values', loaded);
  }

  return loaded;
}

function loadFiles(
  directory: string,
  options: LoadOptions,
  loaded: LoadedConfig,
): void {
  if (!existsSync(directory)) {
    if (options.directoryRequired) {
      loaded.issues.push({
        path: '',
        message: `Config directory "${directory}" does not exist.`,
      });
    }
    return;
  }

  const entries = readdirSync(directory);
  const names = [
    'application',
    ...options.profiles.map((profile) => `application-${profile}`),
  ];

  for (const name of names) {
    // Only config files are candidates, so notes (application.md) or backups
    // (application.yaml.bak) next to them are ignored.
    const candidates = entries.filter((entry) => {
      const extension = extname(entry).toLowerCase();
      return (
        extension !== '' &&
        entry.slice(0, -extension.length) === name &&
        (options.formats.has(extension) || CONFIG_EXTENSIONS.has(extension))
      );
    });

    if (candidates.length === 0) {
      continue;
    }

    if (candidates.length > 1) {
      loaded.issues.push({
        path: '',
        message: `Found several config files for "${name}": ${candidates.join(', ')}. Keep only one.`,
        source: displayPath(directory),
      });
      continue;
    }

    const file = join(directory, candidates[0] as string);
    const source = displayPath(file);
    const extension = extname(file).toLowerCase();
    const format = options.formats.get(extension);

    if (format === undefined) {
      loaded.issues.push({
        path: '',
        message: `No config format is registered for "${extension}" files. Register one with provideConfigFormat().`,
        source,
      });
      continue;
    }

    let parsed: unknown;
    try {
      parsed = format.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      loaded.issues.push({
        path: '',
        message: `Could not parse: ${error instanceof Error ? error.message : String(error)}`,
        source,
      });
      continue;
    }

    if (parsed === null || parsed === undefined) {
      parsed = {};
    }

    if (!isPlainObject(parsed)) {
      loaded.issues.push({
        path: '',
        message: 'Expected a mapping at the top level.',
        source,
      });
      continue;
    }

    loaded.files.push(source);
    merge(loaded.tree, parsed, [], source, loaded);
  }
}

function merge(
  target: ConfigTree,
  source: ConfigTree,
  path: ConfigPath,
  origin: string,
  loaded: LoadedConfig,
): void {
  for (const [key, value] of Object.entries(source)) {
    const childPath = [...path, key];

    if (key === '__proto__') {
      loaded.issues.push({
        path: formatPath(childPath),
        message: 'The key "__proto__" is not allowed.',
        source: origin,
      });
      continue;
    }

    const existing = target[key];

    if (isPlainObject(value)) {
      if (!isPlainObject(existing)) {
        clearOrigins(childPath, loaded.origins);
        target[key] = {};
        loaded.origins.set(pathKey(childPath), origin);
      }
      merge(target[key] as ConfigTree, value, childPath, origin, loaded);
    } else {
      clearOrigins(childPath, loaded.origins);
      target[key] = Array.isArray(value) ? [...(value as unknown[])] : value;
      loaded.origins.set(pathKey(childPath), origin);
    }
  }
}

/** Forgets the origins of a value and everything inside it. */
function clearOrigins(path: ConfigPath, origins: Map<string, string>): void {
  const key = pathKey(path);
  const prefix = `${key.slice(0, -1)},`;

  for (const existing of [...origins.keys()]) {
    if (existing === key || existing.startsWith(prefix)) {
      origins.delete(existing);
    }
  }
}

export function isPlainObject(value: unknown): value is ConfigTree {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function displayPath(path: string): string {
  const relativePath = relative(process.cwd(), path);
  return relativePath === '' || relativePath.startsWith('..')
    ? path
    : relativePath;
}
