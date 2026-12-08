import type { HttpSettings } from './config.js';
import { forbidden } from './errors.js';
import { mergeVary } from './headers.js';
import { errorReply } from './problem-details.js';
import { Reply } from './reply.js';
import type { HttpRequest } from './request.js';

type CorsSettings = HttpSettings['cors'];

export class CorsPolicy {
  private readonly any: boolean;
  private readonly exact: Set<string>;
  private readonly patterns: RegExp[];
  private readonly variesByOrigin: boolean;

  constructor(private readonly options: CorsSettings) {
    const { origins } = options;
    this.any = origins.includes('*');
    this.exact = new Set(origins.filter((origin) => !origin.includes('*')));
    this.patterns = origins
      .filter((origin) => origin !== '*' && origin.includes('*'))
      .map(originPattern);
    this.variesByOrigin = !(this.any && !options.credentials);
  }

  /** Whether `*` is combined with credentials. */
  get allowsAnyOriginWithCredentials(): boolean {
    return this.any && this.options.credentials;
  }

  get enabled(): boolean {
    return this.any || this.exact.size > 0 || this.patterns.length > 0;
  }

  isPreflight(request: HttpRequest): boolean {
    return (
      request.method === 'OPTIONS' &&
      request.headers['origin'] !== undefined &&
      request.headers['access-control-request-method'] !== undefined
    );
  }

  /** Answers a preflight request for a path supporting `methods`. */
  preflight(request: HttpRequest, methods: readonly string[]): Reply {
    const origin = request.headers['origin'] ?? '';
    const allowed = this.allowedOrigin(origin);
    if (allowed === undefined) {
      const refused = errorReply(
        forbidden(`The origin ${origin} is not allowed.`, {
          code: 'origin_not_allowed',
        }),
      );
      return vary(refused, 'Origin');
    }

    let response = this.setOrigin(new Reply(204, undefined), allowed).header(
      'access-control-allow-methods',
      (this.options.methods ?? methods).join(', '),
    );

    const requested = request.headers['access-control-request-headers'];
    const headers = this.options.allowedHeaders?.join(', ') ?? requested;
    if (headers !== undefined && headers !== '') {
      response = response.header('access-control-allow-headers', headers);
    }
    if (this.options.maxAge !== undefined) {
      response = response.header(
        'access-control-max-age',
        String(Math.floor(this.options.maxAge / 1000)),
      );
    }
    if (this.options.allowedHeaders === undefined) {
      response = vary(response, 'Access-Control-Request-Headers');
    }
    return response;
  }

  /** Adds CORS headers to a response for an allowed origin. */
  apply(request: HttpRequest, response: Reply): Reply {
    const varied = this.variesByOrigin ? vary(response, 'Origin') : response;
    const origin = request.headers['origin'];
    const allowed =
      origin === undefined ? undefined : this.allowedOrigin(origin);
    if (allowed === undefined) {
      return varied;
    }
    const withOrigin = this.setOrigin(varied, allowed);
    return this.options.exposedHeaders.length > 0
      ? withOrigin.header(
          'access-control-expose-headers',
          this.options.exposedHeaders.join(', '),
        )
      : withOrigin;
  }

  private allowedOrigin(origin: string): string | undefined {
    if (
      this.exact.has(origin) ||
      this.patterns.some((pattern) => pattern.test(origin))
    ) {
      return origin;
    }
    if (this.any) {
      return this.options.credentials ? origin : '*';
    }
    return undefined;
  }

  private setOrigin(response: Reply, allowed: string): Reply {
    const withOrigin = response.header('access-control-allow-origin', allowed);
    const varied = allowed === '*' ? withOrigin : vary(withOrigin, 'Origin');
    return this.options.credentials
      ? varied.header('access-control-allow-credentials', 'true')
      : varied;
  }
}

function originPattern(pattern: string): RegExp {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('(?:[a-z0-9-]+\\.)*[a-z0-9-]+');
  return new RegExp(`^${source}$`, 'i');
}

function vary(response: Reply, value: string): Reply {
  return response.header('vary', mergeVary(response.headers['vary'], value));
}
