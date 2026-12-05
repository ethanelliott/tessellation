import { errorReply, forbidden } from './errors.js';
import { appendVary as appendVaryHeader } from './headers.js';
import { Reply } from './reply.js';
import type { HttpRequest } from './request.js';

export interface CorsOptions {
  /**
   * Origins allowed to call the API: exact origins such as
   * `https://app.example.com`, subdomain patterns such as
   * `https://*.example.com`, or `*` for any origin. CORS is off when empty.
   */
  origins?: readonly string[];
  /** Methods allowed in preflight responses. Defaults to the methods the path supports. */
  methods?: readonly string[];
  /** Request headers allowed. Defaults to whatever the preflight asks for. */
  allowedHeaders?: readonly string[];
  /** Response headers the browser may read, beyond the CORS-safelisted ones. */
  exposedHeaders?: readonly string[];
  /** Allow cookies and authorization headers. With `*`, the request's origin is echoed back. */
  credentials?: boolean;
  /** How long, in milliseconds, browsers may cache a preflight response. */
  maxAge?: number;
}

/**
 * Cross-origin resource sharing, applied by the engine to every response
 * (including errors) and answering preflight requests for any route.
 */
export class CorsPolicy {
  private readonly any: boolean;
  private readonly exact: Set<string>;
  private readonly patterns: RegExp[];
  /** Whether the reply depends on the request's origin (anything but a plain `*`). */
  private readonly variesByOrigin: boolean;

  constructor(private readonly options: CorsOptions) {
    const origins = options.origins ?? [];
    this.any = origins.includes('*');
    this.exact = new Set(origins.filter((origin) => !origin.includes('*')));
    this.patterns = origins
      .filter((origin) => origin !== '*' && origin.includes('*'))
      .map(originPattern);
    this.variesByOrigin = !(this.any && options.credentials !== true);
  }

  /** Whether `*` is combined with credentials, which lets any site send credentialed requests. */
  get allowsAnyOriginWithCredentials(): boolean {
    return this.any && this.options.credentials === true;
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
      appendVary(refused, 'Origin');
      return refused;
    }

    const response = new Reply(204, undefined);
    this.setOrigin(response, allowed);
    response.header(
      'access-control-allow-methods',
      (this.options.methods ?? methods).join(', '),
    );

    const requested = request.headers['access-control-request-headers'];
    const headers = this.options.allowedHeaders?.join(', ') ?? requested;
    if (headers !== undefined && headers !== '') {
      response.header('access-control-allow-headers', headers);
    }
    if (this.options.maxAge !== undefined) {
      response.header(
        'access-control-max-age',
        String(Math.floor(this.options.maxAge / 1000)),
      );
    }
    if (this.options.allowedHeaders === undefined) {
      appendVary(response, 'Access-Control-Request-Headers');
    }
    return response;
  }

  /** Adds CORS headers to a response for an allowed origin. */
  apply(request: HttpRequest, response: Reply): void {
    // Set even when the origin is missing or refused: a shared cache must
    // not serve this reply to a request from another origin.
    if (this.variesByOrigin) {
      appendVary(response, 'Origin');
    }
    const origin = request.headers['origin'];
    if (origin === undefined) {
      return;
    }
    const allowed = this.allowedOrigin(origin);
    if (allowed === undefined) {
      return;
    }
    this.setOrigin(response, allowed);
    if (
      this.options.exposedHeaders !== undefined &&
      this.options.exposedHeaders.length > 0
    ) {
      response.header(
        'access-control-expose-headers',
        this.options.exposedHeaders.join(', '),
      );
    }
  }

  /** The `access-control-allow-origin` value for an origin, or undefined if it is not allowed. */
  private allowedOrigin(origin: string): string | undefined {
    if (
      this.exact.has(origin) ||
      this.patterns.some((pattern) => pattern.test(origin))
    ) {
      return origin;
    }
    if (this.any) {
      // Browsers reject `*` for credentialed requests, so echo the origin.
      return this.options.credentials ? origin : '*';
    }
    return undefined;
  }

  private setOrigin(response: Reply, allowed: string): void {
    response.header('access-control-allow-origin', allowed);
    if (allowed !== '*') {
      appendVary(response, 'Origin');
    }
    if (this.options.credentials) {
      response.header('access-control-allow-credentials', 'true');
    }
  }
}

/** `https://*.example.com` matches one or more subdomain labels. */
function originPattern(pattern: string): RegExp {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('(?:[a-z0-9-]+\\.)*[a-z0-9-]+');
  return new RegExp(`^${source}$`, 'i');
}

function appendVary(response: Reply, value: string): void {
  appendVaryHeader(response.headers, value);
}
