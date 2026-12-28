import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

import { isPlainObject } from '../util/objects.js';
import {
  type ConfigIssue,
  type ConfigPath,
  formatPath,
  pathKey,
} from './config-error.js';
import type { ConfigFormat } from './formats.js';

export type ConfigTree = Record<string, unknown>;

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
  layers: readonly { readonly key: string; readonly values: ConfigTree }[];
  directory: string | null;
  directoryRequired: boolean;
  profiles: readonly string[];
  values: ConfigTree | undefined;
  formats: Map<string, ConfigFormat>;
}

interface ReplacedValue {
  readonly value: unknown;
  readonly origin: string | undefined;
}

export interface LoadedConfig {
  tree: ConfigTree;
  origins: Map<string, string>;
  replaced: Map<string, ReplacedValue[]>;
  files: string[];
  issues: ConfigIssue[];
}

export const ORIGIN_CODE = 'code';
export const ORIGIN_VALUES = 'provided values';

export function loadConfig(options: LoadOptions): LoadedConfig {
  const loaded: LoadedConfig = {
    tree: {},
    origins: new Map(),
    replaced: new Map(),
    files: [],
    issues: [],
  };

  for (const layer of options.layers) {
    merge(
      loaded.tree,
      { [layer.key]: layer.values },
      { path: [], origin: ORIGIN_CODE, loaded },
    );
  }

  if (options.directory !== null) {
    loadFiles(options.directory, options, loaded);
  }

  if (options.values !== undefined) {
    merge(loaded.tree, options.values, {
      path: [],
      origin: ORIGIN_VALUES,
      loaded,
    });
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

  const entries = readdirSync(directory).sort();
  const names = [
    'application',
    ...options.profiles.map((profile) => `application-${profile}`),
  ];

  for (const name of names) {
    const candidates = entries.filter((entry) =>
      isConfigFile(entry, name, options.formats),
    );
    if (candidates.length > 1) {
      loaded.issues.push({
        path: '',
        message: `Found several config files for "${name}": ${candidates.join(', ')}. Keep only one.`,
        source: displayPath(directory),
      });
    } else if (candidates.length === 1) {
      loadFile(join(directory, candidates[0]), options.formats, loaded);
    }
  }
}

function isConfigFile(
  entry: string,
  name: string,
  formats: Map<string, ConfigFormat>,
): boolean {
  const extension = extname(entry).toLowerCase();
  return (
    extension !== '' &&
    entry.slice(0, -extension.length) === name &&
    (formats.has(extension) || CONFIG_EXTENSIONS.has(extension))
  );
}

function loadFile(
  file: string,
  formats: Map<string, ConfigFormat>,
  loaded: LoadedConfig,
): void {
  const source = displayPath(file);
  const extension = extname(file).toLowerCase();
  const format = formats.get(extension);
  if (format === undefined) {
    loaded.issues.push({
      path: '',
      message: `No config format is registered for "${extension}" files. Register one with provideConfigFormat().`,
      source,
    });
    return;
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
    return;
  }

  parsed ??= {};
  if (!isPlainObject(parsed)) {
    loaded.issues.push({
      path: '',
      message: 'Expected a mapping at the top level.',
      source,
    });
    return;
  }

  loaded.files.push(source);
  merge(loaded.tree, parsed, { path: [], origin: source, loaded });
}

interface MergeSource {
  readonly path: ConfigPath;
  readonly origin: string;
  readonly loaded: LoadedConfig;
}

function merge(
  target: ConfigTree,
  source: ConfigTree,
  from: MergeSource,
): void {
  const { path, origin, loaded } = from;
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
      let child: ConfigTree;
      if (isPlainObject(existing)) {
        child = existing;
      } else {
        clearOrigins(childPath, loaded.origins);
        child = {};
        target[key] = child;
        loaded.origins.set(pathKey(childPath), origin);
      }
      merge(child, value, { ...from, path: childPath });
    } else {
      keepReplaced(childPath, existing, loaded);
      clearOrigins(childPath, loaded.origins);
      target[key] = Array.isArray(value) ? [...(value as unknown[])] : value;
      loaded.origins.set(pathKey(childPath), origin);
    }
  }
}

function keepReplaced(
  path: ConfigPath,
  value: unknown,
  { origins, replaced }: LoadedConfig,
): void {
  if (value === undefined) {
    return;
  }
  const key = pathKey(path);
  const values = replaced.get(key) ?? [];
  values.push({ value, origin: origins.get(key) });
  replaced.set(key, values);
}

function clearOrigins(path: ConfigPath, origins: Map<string, string>): void {
  const key = pathKey(path);
  const prefix = `${key.slice(0, -1)},`;

  for (const existing of [...origins.keys()]) {
    if (existing === key || existing.startsWith(prefix)) {
      origins.delete(existing);
    }
  }
}

function displayPath(path: string): string {
  const relativePath = relative(process.cwd(), path);
  return relativePath === '' || relativePath.startsWith('..')
    ? path
    : relativePath;
}
