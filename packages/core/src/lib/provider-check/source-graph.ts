import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, resolve, sep } from 'node:path';

import { EVERYTHING, SourceFile } from './source-file.js';

const ENDINGS = ['', '.ts', '.mts', '.js', '.mjs', '/index.ts', '/index.js'];
const FRAMEWORK = '@tessellation/';
export const INSTALLED = `${sep}node_modules${sep}`;

export class SourceGraph {
  readonly used = new Map<string, SourceFile>();
  private readonly files = new Map<string, SourceFile | undefined>();
  private readonly resolved = new Map<string, string | undefined>();

  use(path: string): void {
    const file = this.read(path);
    if (file === undefined || this.used.has(path)) {
      return;
    }
    this.used.set(path, file);
    for (const { from, name } of file.imports.values()) {
      this.useExport(path, from, name);
    }
    for (const from of file.loads) {
      this.useExport(path, from, EVERYTHING);
    }
  }

  private resolve(path: string, specifier: string): string | undefined {
    const key = `${dirname(path)}\n${specifier}`;
    if (!this.resolved.has(key)) {
      this.resolved.set(key, find(path, specifier));
    }
    return this.resolved.get(key);
  }

  checkable(path: string, specifier: string): string | undefined {
    return specifier.startsWith(FRAMEWORK)
      ? this.resolve(path, specifier)
      : this.ownFile(path, specifier);
  }

  private useExport(path: string, specifier: string, name: string): void {
    const target = this.ownFile(path, specifier);
    if (target === undefined) {
      return;
    }
    for (const source of this.sourcesOf(target, name, new Set())) {
      this.use(source);
    }
  }

  private sourcesOf(path: string, name: string, seen: Set<string>): string[] {
    const file = this.read(path);
    if (file === undefined || seen.has(`${path}\n${name}`)) {
      return [];
    }
    seen.add(`${path}\n${name}`);
    const follow = (from: string, wanted: string): string[] => {
      const target = this.ownFile(path, from);
      return target === undefined ? [] : this.sourcesOf(target, wanted, seen);
    };
    if (name === EVERYTHING) {
      return [
        path,
        ...[...file.exports.values()].flatMap((entry) =>
          entry === undefined ? [] : follow(entry.from, entry.name),
        ),
        ...file.spreads.flatMap((from) => follow(from, EVERYTHING)),
      ];
    }
    if (file.exports.has(name)) {
      const entry = file.exports.get(name);
      return entry === undefined ? [path] : follow(entry.from, entry.name);
    }
    return file.spreads.flatMap((from) => follow(from, name));
  }

  private ownFile(path: string, specifier: string): string | undefined {
    if (specifier.startsWith(FRAMEWORK)) {
      return undefined;
    }
    const target = this.resolve(path, specifier);
    return target?.includes(INSTALLED) === true ? undefined : target;
  }

  private read(path: string): SourceFile | undefined {
    if (!this.files.has(path)) {
      this.files.set(path, readSource(path));
    }
    return this.files.get(path);
  }
}

function readSource(path: string): SourceFile | undefined {
  try {
    return new SourceFile(readFileSync(path, 'utf8'));
    // eslint-disable-next-line tessellation/require-error-cause -- source that cannot be read is source that cannot be checked.
  } catch {
    return undefined;
  }
}

function find(path: string, specifier: string): string | undefined {
  if (specifier.startsWith('node:') || specifier.startsWith('bun:')) {
    return undefined;
  }
  if (/^\.{0,2}\//.test(specifier)) {
    return findFile(resolve(dirname(path), specifier));
  }
  try {
    return resolvePackage(path, specifier);
    // eslint-disable-next-line tessellation/require-error-cause -- what it imports is then not checked.
  } catch {
    return undefined;
  }
}

export function findFile(path: string): string | undefined {
  const bases = [path, path.replace(/\.(m?)js$/, '.$1ts')];
  return bases
    .flatMap((base) => ENDINGS.map((ending) => base + ending))
    .find(
      (candidate) =>
        statSync(candidate, { throwIfNoEntry: false })?.isFile() === true,
    );
}

function resolvePackage(path: string, specifier: string): string | undefined {
  const found = createRequire(path).resolve(specifier);
  return isAbsolute(found) ? found : undefined;
}
