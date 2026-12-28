import { isDeepStrictEqual } from 'node:util';

import { isPlainObject } from '../util/objects.js';
import {
  ConfigError,
  type ConfigIssue,
  type ConfigPath,
  formatPath,
  isWithin,
  pathKey,
} from './config-error.js';
import type { ConfigSection } from './config-section.js';
import {
  loadConfig,
  type LoadedConfig,
  type LoadOptions,
  ORIGIN_CODE,
  ORIGIN_VALUES,
} from './loader.js';
import { Secret } from './secret.js';
import type { StandardSchemaIssue } from './standard-schema.js';
import {
  type ResolvedTemplates,
  resolveTemplates,
  type TemplateContext,
} from './template.js';
import { removeAt, setAt, valueAt, writtenValue } from './tree-path.js';

export interface ConfigInputs extends LoadOptions, TemplateContext {
  readonly issues: readonly ConfigIssue[];
}

/** A secret whose value comes from a file of the application, not from a placeholder. */
export interface WrittenSecret {
  readonly path: string;
  /** The file it is in. */
  readonly source: string;
  /** It is the default of a placeholder that is not set. */
  readonly fallback: boolean;
}

/** What `review()` of `ConfigService` found. */
export interface ConfigReview {
  readonly problems: readonly ConfigIssue[];
  /** Placeholders without a value or a default. */
  readonly missing: readonly ConfigIssue[];
  readonly secrets: readonly WrittenSecret[];
}

export class ConfigState {
  readonly files: readonly string[];

  private readonly profiles: readonly string[];
  private readonly written: LoadedConfig['tree'];
  private readonly tree: LoadedConfig['tree'];
  private readonly origins: LoadedConfig['origins'];
  private readonly replaced: LoadedConfig['replaced'];
  private readonly templateContext: TemplateContext;
  private readonly templates: ResolvedTemplates;
  private readonly globalIssues: readonly ConfigIssue[];
  private readonly cache = new Map<ConfigSection<unknown>, unknown>();

  constructor(inputs: ConfigInputs) {
    const { issues, profiles } = inputs;
    const loaded = loadConfig({
      ...inputs,
      profiles: issues.length === 0 ? profiles : [],
    });
    this.profiles = profiles;
    this.files = loaded.files;
    this.origins = loaded.origins;
    this.replaced = loaded.replaced;
    this.templateContext = inputs;
    this.written = loaded.tree;
    this.templates = resolveTemplates(loaded.tree, inputs);
    this.tree = this.templates.tree;
    this.globalIssues = [...issues, ...loaded.issues];
  }

  adoptUnchanged(
    previous: ConfigState,
    sections: readonly ConfigSection<unknown>[],
  ): ConfigSection<unknown>[] {
    const changed: ConfigSection<unknown>[] = [];
    for (const section of new Set(sections)) {
      const { key } = section;
      if (isDeepStrictEqual(this.tree[key], previous.tree[key])) {
        this.cache.set(section, previous.section(section));
      } else {
        changed.push(section);
      }
    }
    return changed;
  }

  section<T>(section: ConfigSection<T>): T {
    if (!this.cache.has(section)) {
      const issues = [...this.globalIssues, ...this.sectionIssues(section)];
      if (issues.length > 0) {
        throw new ConfigError(issues, this.profiles);
      }
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the cache holds each section's own validated value.
    return this.cache.get(section) as T;
  }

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
          message: `Unknown config section.${
            suggestion === undefined ? '' : ` Did you mean "${suggestion}"?`
          }`,
          source: this.describeSource([key]),
        });
      }
    }

    if (issues.length > 0) {
      throw new ConfigError(issues, this.profiles);
    }
  }

  review(sections: readonly ConfigSection<unknown>[]): ConfigReview {
    const missing = this.templates.issues
      .filter((issue) => issue.missing)
      .map((issue) => this.templateIssue(issue));
    const known = new Set(missing.map(({ path }) => path));
    return {
      problems: this.problems(sections).filter(({ path }) => !known.has(path)),
      missing,
      secrets: [...new Set(sections)].flatMap((section) =>
        secretPaths(this.cache.get(section), [section.key]).flatMap((path) =>
          this.writtenSecret(path),
        ),
      ),
    };
  }

  private problems(
    sections: readonly ConfigSection<unknown>[],
  ): readonly ConfigIssue[] {
    try {
      this.validate(sections);
      return [];
    } catch (error) {
      if (error instanceof ConfigError) {
        return error.issues;
      }
      throw error;
    }
  }

  private writtenSecret(path: ConfigPath): WrittenSecret[] {
    const { value, path: holder } = writtenValue(this.written, path);
    const origin = this.originOf(holder);
    if (
      origin === undefined ||
      origin === ORIGIN_CODE ||
      origin === ORIGIN_VALUES ||
      typeof value !== 'string' ||
      this.templates.sources.has(pathKey(holder))
    ) {
      return [];
    }
    const placeholder = /(?<!\$)\$\{/.test(value);
    return placeholder && !value.includes(':-')
      ? []
      : [{ path: formatPath(path), source: origin, fallback: placeholder }];
  }

  private templateIssue({
    path,
    message,
  }: ResolvedTemplates['issues'][number]): ConfigIssue {
    return {
      path: formatPath(path),
      message,
      source: this.describeSource(path),
    };
  }

  private sectionIssues(section: ConfigSection<unknown>): ConfigIssue[] {
    const sectionPath = [section.key];
    this.leaveOutRefusedBlanks(section);
    const issues: ConfigIssue[] = this.templates.issues
      .filter((issue) => isWithin(issue.path, sectionPath))
      .map((issue) => this.templateIssue(issue));

    const result = section.schema['~standard'].validate(
      this.tree[section.key] ?? {},
    );

    if (result instanceof Promise) {
      // eslint-disable-next-line tessellation/require-error-cause -- reported as a config issue below; this only marks the rejection handled.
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
          continue;
        }
        issues.push({
          path: formatPath(path),
          message: schemaIssue.message + this.templateHint(section, path),
          source: this.describeSource(path),
        });
      }
    } else if (issues.length === 0) {
      this.cache.set(section, result.value);
    }

    return issues;
  }

  private leaveOutRefusedBlanks(section: ConfigSection<unknown>): void {
    let refused = this.refusedBlanks(section);
    while (refused.length > 0) {
      for (const path of refused) {
        this.leaveOut(path);
      }
      refused = this.refusedBlanks(section);
    }
  }

  private refusedBlanks(section: ConfigSection<unknown>): ConfigPath[] {
    const blanks = [...this.templates.blanks.values()].filter((path) =>
      isWithin(path, [section.key]),
    );
    if (blanks.length === 0) {
      return [];
    }
    const result = section.schema['~standard'].validate(this.tree[section.key]);
    if (result instanceof Promise) {
      // eslint-disable-next-line tessellation/require-error-cause -- sectionIssues() reports asynchronous schemas; this marks the rejection handled.
      result.catch(() => undefined);
      return [];
    }
    const refused = new Set(
      result.issues?.map((issue) =>
        pathKey([section.key, ...normalizePath(issue)]),
      ),
    );
    return blanks.filter((path) => refused.has(pathKey(path)));
  }

  private leaveOut(path: ConfigPath): void {
    const key = pathKey(path);
    const { blanks, failed, issues } = this.templates;
    blanks.delete(key);
    const beneath = this.replaced.get(key)?.pop();
    if (beneath === undefined) {
      removeAt(this.tree, path);
      return;
    }

    setAt(this.written, path, beneath.value);
    if (beneath.origin !== undefined) {
      this.origins.set(key, beneath.origin);
    }
    const resolved = resolveTemplates(this.written, this.templateContext);
    setAt(this.tree, path, valueAt(resolved.tree, path));
    this.templates.sources.set(key, resolved.sources.get(key) ?? []);
    if (resolved.blanks.has(key)) {
      blanks.set(key, path);
    }
    if (resolved.failed.has(key)) {
      failed.add(key);
      issues.push(
        ...resolved.issues.filter((issue) => isWithin(issue.path, path)),
      );
    }
  }

  private isFailedTemplate(path: ConfigPath): boolean {
    for (let length = path.length; length > 0; length -= 1) {
      if (this.templates.failed.has(pathKey(path.slice(0, length)))) {
        return true;
      }
    }
    return false;
  }

  private templateHint(
    section: ConfigSection<unknown>,
    path: ConfigPath,
  ): string {
    const sources = this.templates.sources.get(pathKey(path)) ?? [];
    const fromPlaceholder = sources.some(
      (source) => source.startsWith('env ') || source.startsWith('file '),
    );
    const typed = typedValue(valueAt(this.tree, path));

    return fromPlaceholder &&
      typed !== undefined &&
      this.acceptsTyped(section, path, typed)
      ? ' Placeholder values are strings; convert them in the schema (e.g. z.coerce.number() or z.stringbool()).'
      : '';
  }

  private acceptsTyped(
    section: ConfigSection<unknown>,
    path: ConfigPath,
    typed: number | boolean,
  ): boolean {
    const tree = structuredClone(this.tree[section.key]);
    setAt(tree, path.slice(1), typed);
    const result = section.schema['~standard'].validate(tree);
    if (result instanceof Promise) {
      // eslint-disable-next-line tessellation/require-error-cause -- only the synchronous outcome decides the hint; this marks the rejection handled.
      result.catch(() => undefined);
      return false;
    }
    const failing = formatPath(path);
    return !(result.issues ?? []).some(
      (issue) => formatPath([section.key, ...normalizePath(issue)]) === failing,
    );
  }

  private describeSource(path: ConfigPath): string | undefined {
    const origin = this.originOf(path);
    const sources = this.templates.sources.get(pathKey(path)) ?? [];
    const parts = [...(origin === undefined ? [] : [origin]), ...sources];
    return parts.length > 0 ? parts.join(', ') : undefined;
  }

  private originOf(path: ConfigPath): string | undefined {
    for (let { length } = path; length > 0; length -= 1) {
      const origin = this.origins.get(pathKey(path.slice(0, length)));
      if (origin !== undefined) {
        return origin;
      }
    }
    return undefined;
  }
}

function secretPaths(value: unknown, path: ConfigPath): ConfigPath[] {
  if (value instanceof Secret) {
    return [path];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => secretPaths(item, [...path, index]));
  }
  return isPlainObject(value)
    ? Object.entries(value).flatMap(([key, item]) =>
        secretPaths(item, [...path, key]),
      )
    : [];
}

function normalizePath(issue: StandardSchemaIssue): (string | number)[] {
  return (issue.path ?? []).map((segment) => {
    const key = typeof segment === 'object' ? segment.key : segment;
    return typeof key === 'number' ? key : String(key);
  });
}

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
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }

  return previous[b.length];
}

function typedValue(value: unknown): number | boolean | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const text = value.trim();
  if (text === 'true' || text === 'false') {
    return text === 'true';
  }
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : undefined;
}
