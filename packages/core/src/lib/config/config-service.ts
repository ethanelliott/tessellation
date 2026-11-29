import { readFileSync } from 'node:fs';

import { inject } from '../di/inject.js';
import {
  ConfigError,
  type ConfigIssue,
  type ConfigPath,
  formatPath,
  isWithin,
  pathKey,
} from './config-error.js';
import { CONFIG_OPTIONS } from './config-options.js';
import type { ConfigSection } from './config-section.js';
import { CONFIG_FORMATS, formatsByExtension } from './formats.js';
import { type ConfigTree, isPlainObject, loadConfig } from './loader.js';
import type { StandardSchemaIssue } from './standard-schema.js';
import { resolveTemplates, type ResolvedTemplates } from './template.js';

/**
 * Loads, resolves and validates configuration. Files are read once, when the
 * service is created.
 */
export class ConfigService {
  /** Active profiles, lowest precedence first. */
  readonly profiles: readonly string[];
  /** Files that were loaded, lowest precedence first. */
  readonly files: readonly string[];

  private readonly tree: ConfigTree;
  private readonly origins: Map<string, string>;
  private readonly templates: ResolvedTemplates;
  /** Problems that affect the whole configuration, such as unreadable files. */
  private readonly globalIssues: ConfigIssue[];
  private readonly cache = new Map<ConfigSection<unknown>, unknown>();

  constructor() {
    const options = inject(CONFIG_OPTIONS);
    const env = options.env ?? process.env;
    const globalIssues: ConfigIssue[] = [];

    const profiles =
      options.profiles ?? parseProfiles(env['TESSELLATION_PROFILES']);
    for (const profile of profiles) {
      if (!/^[\w.-]+$/.test(profile)) {
        globalIssues.push({
          path: '',
          message: `Invalid profile name "${profile}". Use letters, digits, ".", "_" and "-".`,
        });
      }
    }
    this.profiles = profiles;

    const environmentDirectory = env['TESSELLATION_CONFIG_DIR'];
    const directory =
      options.directory === null
        ? null
        : (options.directory ?? environmentDirectory ?? 'config');

    const loaded = loadConfig({
      directory,
      directoryRequired:
        options.directory !== undefined || environmentDirectory !== undefined,
      profiles: globalIssues.length === 0 ? profiles : [],
      values: options.values,
      formats: formatsByExtension(
        inject(CONFIG_FORMATS, { optional: true }) ?? [],
      ),
    });

    this.files = loaded.files;
    this.origins = loaded.origins;
    this.templates = resolveTemplates(loaded.tree, {
      env,
      readFile: (file) => readFileSync(file, 'utf8'),
    });
    this.tree = this.templates.tree;
    // Loading problems (unreadable files, rejected keys) make every section
    // suspect, so they are reported whichever section is requested.
    this.globalIssues = [...globalIssues, ...loaded.issues];
  }

  /**
   * Returns the validated value of a section, validating it on first use.
   * Throws a `ConfigError` if the section or the configuration as a whole is
   * invalid.
   */
  section<T>(section: ConfigSection<T>): T {
    if (this.cache.has(section)) {
      return this.cache.get(section) as T;
    }

    const issues = [...this.globalIssues, ...this.sectionIssues(section)];
    if (issues.length > 0) {
      throw new ConfigError(issues, this.profiles);
    }

    return this.cache.get(section) as T;
  }

  /**
   * Validates every section and reports top-level keys that no section
   * claims. Throws a single `ConfigError` listing every problem.
   */
  validate(sections: readonly ConfigSection<unknown>[]): void {
    const issues = [...this.globalIssues];
    const byKey = new Map<string, ConfigSection<unknown>>();

    for (const section of new Set(sections)) {
      const existing = byKey.get(section.key);
      if (existing !== undefined && existing !== section) {
        issues.push({
          path: section.key,
          message: `Two different config sections are registered for "${section.key}".`,
        });
        continue;
      }
      byKey.set(section.key, section);
      issues.push(...this.sectionIssues(section));
    }

    for (const key of Object.keys(this.tree)) {
      if (!byKey.has(key)) {
        const suggestion = closest(key, [...byKey.keys()]);
        issues.push({
          path: key,
          message:
            'Unknown config section.' +
            (suggestion === undefined ? '' : ` Did you mean "${suggestion}"?`),
          source: this.describeSource([key]),
        });
      }
    }

    if (issues.length > 0) {
      throw new ConfigError(issues, this.profiles);
    }
  }

  private sectionIssues(section: ConfigSection<unknown>): ConfigIssue[] {
    const sectionPath = [section.key];
    const issues: ConfigIssue[] = this.templates.issues
      .filter((issue) => isWithin(issue.path, sectionPath))
      .map((issue) => ({
        path: formatPath(issue.path),
        message: issue.message,
        source: this.describeSource(issue.path),
      }));

    const result = section.schema['~standard'].validate(this.tree[section.key]);

    if (result instanceof Promise) {
      // Avoid an unhandled rejection from the discarded promise.
      result.catch(() => undefined);
      issues.push({
        path: section.key,
        message:
          'The schema validates asynchronously; config schemas must be synchronous.',
      });
      return issues;
    }

    if (result.issues !== undefined) {
      for (const schemaIssue of result.issues) {
        const path: ConfigPath = [section.key, ...normalizePath(schemaIssue)];
        if (this.isFailedTemplate(path)) {
          continue; // Already reported as a template issue.
        }
        issues.push({
          path: formatPath(path),
          message: schemaIssue.message + this.templateHint(path),
          source: this.describeSource(path),
        });
      }
    } else if (issues.length === 0) {
      this.cache.set(section, result.value);
    }

    return issues;
  }

  private isFailedTemplate(path: ConfigPath): boolean {
    for (let length = path.length; length > 0; length -= 1) {
      if (this.templates.failed.has(pathKey(path.slice(0, length)))) {
        return true;
      }
    }
    return false;
  }

  /**
   * When a number- or boolean-like string from an env/file placeholder fails
   * validation, the schema most likely expects the converted type.
   */
  private templateHint(path: ConfigPath): string {
    const sources = this.templates.sources.get(pathKey(path)) ?? [];
    const fromPlaceholder = sources.some(
      (source) => source.startsWith('env ') || source.startsWith('file '),
    );
    const value = this.valueAt(path);
    const looksTyped =
      typeof value === 'string' &&
      /^(-?\d+(\.\d+)?|true|false)$/.test(value.trim());

    return fromPlaceholder && looksTyped
      ? ' Placeholder values are strings; convert them in the schema (e.g. z.coerce.number() or z.stringbool()).'
      : '';
  }

  private valueAt(path: ConfigPath): unknown {
    let node: unknown = this.tree;
    for (const segment of path) {
      if (Array.isArray(node) || isPlainObject(node)) {
        node = (node as Record<string | number, unknown>)[segment];
      } else {
        return undefined;
      }
    }
    return node;
  }

  /** Where a value came from: the file that set it and any placeholders. */
  private describeSource(path: ConfigPath): string | undefined {
    let origin: string | undefined;
    for (
      let length = path.length;
      length > 0 && origin === undefined;
      length -= 1
    ) {
      origin = this.origins.get(pathKey(path.slice(0, length)));
    }

    const sources = this.templates.sources.get(pathKey(path)) ?? [];
    const parts = [...(origin === undefined ? [] : [origin]), ...sources];
    return parts.length > 0 ? parts.join(', ') : undefined;
  }
}

function parseProfiles(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((profile) => profile.trim())
    .filter((profile) => profile !== '');
}

function normalizePath(issue: StandardSchemaIssue): (string | number)[] {
  return (issue.path ?? []).map((segment) => {
    const key =
      typeof segment === 'object' && segment !== null ? segment.key : segment;
    return typeof key === 'number' ? key : String(key);
  });
}

/** The candidate within edit distance 2 of `key`, if any. */
function closest(
  key: string,
  candidates: readonly string[],
): string | undefined {
  let best: string | undefined;
  let bestDistance = 3;

  for (const candidate of candidates) {
    const distance = editDistance(key, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }

  return best;
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);

  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        (previous[j] as number) + 1,
        (current[j - 1] as number) + 1,
        (previous[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }

  return previous[b.length] as number;
}
