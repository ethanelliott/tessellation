import { InjectionToken, provide, type Provider } from '@tessellation/core';

import type { CompiledRoute } from './compile.js';
import { deprecate, type Deprecate, type Deprecation } from './deprecation.js';
import { badRequest } from './errors.js';
import { mergeVary } from './headers.js';
import type { Reply } from './reply.js';
import type { HttpRequest } from './request.js';

/** The versions of the API a route is in. */
export interface VersionRange {
  /** The first version with the route. Defaults to the oldest. */
  from?: string;
  /** The first version without the route. Defaults to none: it is in every later version. */
  before?: string;
}

export interface ApiVersionsOptions {
  /** Every version served, oldest first. */
  versions: readonly string[];
  /** The version for requests that name none. Defaults to the oldest, so that clients from before there were versions keep working. */
  default?: string;
  /** The request header that names a version. Defaults to `api-version`. */
  header?: string;
  /** Versions that will go away, by name. */
  deprecated?: Readonly<Record<string, Deprecation>>;
}

export const API_VERSIONS = new InjectionToken<ApiVersions>('API_VERSIONS');

/**
 * Serves several versions of the API at the same paths. Clients choose one
 * with the `api-version` header. A route is in every version unless its
 * `versions` say otherwise, so a new version only repeats what it changes.
 *
 * @example
 * ```ts
 * provideApiVersions({ versions: ['2026-01-01', '2026-10-01'] });
 *
 * routes('/orders', (r) => [
 *   r.get('/', { versions: { before: '2026-10-01' }, handler: listOrders }),
 *   r.get('/', { versions: { from: '2026-10-01' }, handler: pageOrders }),
 *   r.post('/', { handler: createOrder }),
 * ]);
 * ```
 */
export function provideApiVersions(options: ApiVersionsOptions): Provider {
  return provide(API_VERSIONS, { useFactory: () => new ApiVersions(options) });
}

const HEADER = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;
const VERSION = /^[\w.-]+$/;

export class ApiVersions {
  readonly header: string;
  readonly list: readonly string[];
  readonly default: string;
  private readonly deprecations = new Map<string, Deprecate>();

  constructor(options: ApiVersionsOptions) {
    const { versions, header = 'api-version', deprecated = {} } = options;
    this.header = header.toLowerCase();
    this.list = versions;
    if (!HEADER.test(this.header)) {
      throw new Error(`"${header}" is not a header name.`);
    }
    const invalid = versions.find((version) => !VERSION.test(version));
    if (invalid !== undefined || new Set(versions).size !== versions.length) {
      throw new Error(
        `API versions must differ and have only letters, digits, ".", "_" and "-", not ${versions.join(', ')}.`,
      );
    }
    this.default = this.checked(
      options.default ?? versions[0],
      'provideApiVersions()',
    );
    for (const [version, deprecation] of Object.entries(deprecated)) {
      this.deprecations.set(
        this.checked(version, 'provideApiVersions()'),
        deprecate(`API version ${version}`, deprecation),
      );
    }
  }

  get newest(): string {
    return this.list.at(-1) ?? this.default;
  }

  of(request: HttpRequest): string {
    const asked = request.headers[this.header];
    if (asked === undefined) {
      return this.default;
    }
    if (!this.list.includes(asked)) {
      throw badRequest(
        `There is no version "${asked}" of this API. Its versions are ${this.list.join(', ')}.`,
        { code: 'unknown_api_version' },
      );
    }
    return asked;
  }

  routesIn(version: string, routes: readonly CompiledRoute[]): CompiledRoute[] {
    const index = this.list.indexOf(
      this.checked(version, 'The OpenAPI document'),
    );
    return routes.filter((route) => {
      const { from, before } = this.rangeOf(route);
      return from <= index && index < before;
    });
  }

  describe(request: HttpRequest, reply: Reply): Reply {
    const varied = reply.header(
      'vary',
      mergeVary(reply.headers['vary'], this.header),
    );
    const version = request.apiVersion;
    if (version === undefined) {
      return varied;
    }
    const described = varied.header(this.header, version);
    return this.deprecations.get(version)?.(described) ?? described;
  }

  isDeprecated(version: string): boolean {
    return this.deprecations.has(version);
  }

  private rangeOf({ method, path, versions }: CompiledRoute): {
    from: number;
    before: number;
  } {
    const at = (version: string): number =>
      this.list.indexOf(this.checked(version, `${method} ${path}`));
    const from = Math.max(
      0,
      ...versions.map((range) => at(range.from ?? this.list[0])),
    );
    const before = Math.min(
      this.list.length,
      ...versions.map(({ before: end }) =>
        end === undefined ? this.list.length : at(end),
      ),
    );
    if (from >= before) {
      throw new Error(`${method} ${path} is in no version of the API.`);
    }
    return { from, before };
  }

  private checked(version: string | undefined, where: string): string {
    if (version === undefined || !this.list.includes(version)) {
      throw new Error(
        `${where} names the API version "${String(version)}", which is not one of ${this.list.join(', ')}.`,
      );
    }
    return version;
  }
}
