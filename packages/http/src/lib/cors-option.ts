import type { settings } from '@tessellation/core';

import { HttpConfig } from './config.js';
import { CorsPolicy } from './cors.js';

/** Which other sites' pages may call a route, for `cors` of a route or a group. As `http.cors` in the configuration. */
export interface CorsOptions {
  /** Allowed origins: exact, `https://*.example.com` or `*`. None is the same as `cors: false`. */
  origins: readonly string[];
  /** Methods allowed in preflight responses. Defaults to those of the path that have this same `cors`. */
  methods?: readonly string[];
  /** Request headers allowed. Defaults to whatever the preflight asks for. */
  allowedHeaders?: readonly string[];
  /** Response headers the browser may read, beyond the CORS-safelisted ones. */
  exposedHeaders?: readonly string[];
  /** Allow cookies and authorization headers. */
  credentials?: boolean;
  /**
   * Allow `*` together with `credentials`: any website can then send requests
   * with your users' cookies. Refused at startup unless this is set.
   */
  allowAnyOriginWithCredentials?: boolean;
  /** How long browsers may cache preflight responses, such as `10m`. */
  maxAge?: settings.Duration;
}

/** The CORS policy, for a route or a group. */
export interface CorsOption {
  /**
   * Which other sites' pages may call the route, or `false` for none. Replaces
   * what the enclosing group says, or `http.cors`, as a whole.
   */
  cors?: CorsOptions | false;
}

export function corsPolicy(
  cors: CorsOptions | false,
  where: string,
): CorsPolicy {
  const result = HttpConfig.schema['~standard'].validate({
    cors: cors === false ? {} : cors,
  });
  if (result instanceof Promise) {
    throw new TypeError('The settings of http.cors are checked at once.');
  }
  if (result.issues !== undefined) {
    const issues = result.issues.map(({ message }) => message).join('; ');
    throw new Error(`cors of ${where} is not valid: ${issues}`);
  }
  return new CorsPolicy(result.value.cors, `cors of ${where}`);
}

export function ownCors(
  { cors }: CorsOption,
  where: string,
): CorsPolicy | undefined {
  return cors === undefined ? undefined : corsPolicy(cors, where);
}
