import { documentErrors } from './documented-errors.js';
import { forbidden } from './errors.js';
import { errorReply } from './problem-details.js';
import { type HttpRequest, requestState } from './request.js';
import type { Middleware } from './routes.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface CsrfOptions {
  /**
   * Other origins allowed to send writes, such as `https://admin.example.com`.
   * The app's own origin is always allowed.
   */
  origins?: readonly string[];
  /** Also allow writes from other origins on the same site, such as sibling subdomains. Defaults to false. */
  allowSameSite?: boolean;
}

/**
 * Refuses cross-origin writes from browsers, answering 403. Requests with a
 * method other than `GET`, `HEAD` or `OPTIONS` must come from the app's own
 * origin or one of `origins`, as the browser reports it in `Sec-Fetch-Site`
 * or, from older browsers, `Origin`. Requests that send neither, such as
 * those from servers and command-line tools, are let through: they carry no
 * browser cookies, so cannot be forged by another site.
 *
 * Use it on routes authenticated by cookies; token-authenticated APIs do not
 * need it.
 *
 * @example
 * ```ts
 * provideHttpMiddleware(csrf({ origins: ['https://admin.example.com'] }));
 * ```
 */
export function csrf(options: CsrfOptions = {}): Middleware {
  const trusted = new Set(options.origins?.map(normalizedOrigin));
  const allowSameSite = options.allowSameSite ?? false;

  return documentErrors(
    (context, next) => {
      const { request } = context;
      if (
        SAFE_METHODS.has(request.method) ||
        isAllowed(request, trusted, allowSameSite)
      ) {
        return next();
      }
      return errorReply(
        forbidden('Cross-origin requests may not change state.', {
          code: 'cross_origin_request',
        }),
      );
    },
    { 403: 'The request came from another origin.' },
  );
}

function isAllowed(
  request: HttpRequest,
  trusted: ReadonlySet<string>,
  allowSameSite: boolean,
): boolean {
  const origin = request.header('origin');
  if (origin !== undefined && trusted.has(origin)) {
    return true;
  }
  const site = request.header('sec-fetch-site');
  if (site !== undefined) {
    return (
      site === 'same-origin' ||
      site === 'none' ||
      (allowSameSite && site === 'same-site')
    );
  }
  return origin === undefined || isSameHost(request, origin);
}

function isSameHost(request: HttpRequest, origin: string): boolean {
  if (origin === 'null' || !URL.canParse(origin)) {
    return false;
  }
  const forwarded =
    requestState(request).trustedProxies > 0
      ? request.header('x-forwarded-host')?.split(',')[0]?.trim()
      : undefined;
  const host = forwarded ?? request.header('host');
  return new URL(origin).host === host?.toLowerCase();
}

function normalizedOrigin(origin: string): string {
  if (!URL.canParse(origin) || new URL(origin).origin !== origin) {
    throw new Error(
      `csrf() origins must be origins such as https://example.com, not ${origin}.`,
    );
  }
  return origin;
}
