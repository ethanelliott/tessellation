import { realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';

import type { settings } from '@tessellation/core';

import { notFound } from '../errors.js';
import { redirect, type Reply } from '../reply.js';
import type { HttpRequest } from '../request.js';
import { routes, type RouteTree } from '../routes.js';
import { cacheControl, file, type FileBody, statIfPresent } from './file.js';

export interface StaticFilesOptions {
  /** The directory to serve. */
  root: string;
  /**
   * How long clients and caches may reuse a file without asking, such as
   * `1h`. Defaults to 0: they ask each time, and get a 304 while the file is
   * unchanged.
   */
  maxAge?: settings.Duration;
  /** Marks files as never changing at their URL, for names that carry a hash. */
  immutable?: boolean;
  /** The file sent for a directory. Defaults to `index.html`; `false` sends none. */
  index?: string | false;
  /**
   * A file sent, uncached, for paths that match nothing, to browsers asking
   * for a page: `index.html` for a single-page app that routes on the client.
   */
  fallback?: string;
  /** Serve names that start with a dot. Defaults to false, except for `.well-known`. */
  dotfiles?: boolean;
  /**
   * Serve files that symlinks lead to outside `root`. Defaults to false:
   * links that stay inside the directory are followed, others are not served.
   */
  followSymlinks?: boolean;
}

type Found = 'directory' | { readonly file: string } | undefined;
type Served = Reply<FileBody> | Reply<undefined>;

class StaticDirectory {
  private readonly root: string;
  private readonly cache: string;
  private readonly index: string | false;
  private readonly fallback: string | undefined;
  private readonly dotfiles: boolean;
  private readonly followSymlinks: boolean;
  private realRoot: Promise<string> | undefined;

  constructor(options: StaticFilesOptions) {
    this.root = resolve(options.root);
    this.cache =
      cacheControl({
        maxAge: options.maxAge ?? 0,
        immutable: options.immutable,
      }) ?? 'no-cache';
    this.index = options.index ?? 'index.html';
    this.dotfiles = options.dotfiles ?? false;
    this.followSymlinks = options.followSymlinks ?? false;
    if (options.fallback !== undefined) {
      this.fallback = this.inside(options.fallback);
      if (this.fallback === undefined) {
        throw new Error(
          `The static fallback ${options.fallback} is outside ${this.root}.`,
        );
      }
    }
  }

  async serve(relative: string, request: HttpRequest): Promise<Served> {
    const found = await this.find(relative);
    if (found === 'directory' && this.index !== false) {
      if (!request.path.endsWith('/')) {
        const query =
          request.queryString === '' ? '' : `?${request.queryString}`;
        return redirect(`${request.path}/${query}`, 301);
      }
      const page = await this.find(join(relative, this.index));
      if (typeof page === 'object') {
        return this.send(page.file, this.cache);
      }
    }
    if (typeof found === 'object') {
      return this.send(found.file, this.cache);
    }
    if (
      this.fallback !== undefined &&
      wantsPage(request) &&
      (await this.contains(this.fallback))
    ) {
      return this.send(this.fallback, 'no-cache');
    }
    throw notFound('No file here.', { code: 'file_not_found' });
  }

  private async send(path: string, cache: string): Promise<Reply<FileBody>> {
    return file(path, { headers: { 'cache-control': cache } });
  }

  private async find(relative: string): Promise<Found> {
    const segments = relative.split('/').filter((segment) => segment !== '');
    const refused =
      relative.includes('\0') ||
      segments.some(
        (segment) => segment === '..' || (!this.dotfiles && hidden(segment)),
      );
    const target = refused ? undefined : this.inside(segments.join('/'));
    const stats =
      target === undefined ? undefined : await statIfPresent(target);
    if (
      target === undefined ||
      stats === undefined ||
      !(await this.contains(target))
    ) {
      return undefined;
    }
    if (stats.isFile()) {
      return { file: target };
    }
    return stats.isDirectory() ? 'directory' : undefined;
  }

  private async contains(target: string): Promise<boolean> {
    if (this.followSymlinks) {
      return true;
    }
    this.realRoot ??= realpath(this.root);
    const [root, real] = await Promise.all([this.realRoot, realpath(target)]);
    return real === root || real.startsWith(root + sep);
  }

  private inside(relative: string): string | undefined {
    if (isAbsolute(relative)) {
      return undefined;
    }
    const target = resolve(this.root, relative);
    return target === this.root || target.startsWith(this.root + sep)
      ? target
      : undefined;
  }
}

function hidden(segment: string): boolean {
  return segment.startsWith('.') && segment !== '.well-known';
}

function wantsPage(request: HttpRequest): boolean {
  return request.headers['accept']?.includes('text/html') ?? false;
}

/**
 * Serves the files under a directory at `path`, answering conditional and
 * range requests, as routes to include anywhere in the route tree. Paths
 * that would leave the directory, and dotfiles, are not served.
 *
 * ```ts
 * provideRoutes(
 *   api,
 *   staticFiles('/', { root: 'public', fallback: 'index.html' }),
 * );
 * ```
 */
export function staticFiles(
  path: string,
  options: StaticFilesOptions,
): RouteTree {
  const directory = new StaticDirectory(options);
  return routes(path, { hidden: true }, (r) => [
    r.get('/*file', {
      handler: ({ params, request }) => directory.serve(params.file, request),
    }),
  ]);
}
