import { type CookieOptions, serializeCookie } from './cookies.js';
import type { HttpError } from './errors.js';

/** A response with an explicit status and headers. */
export class Reply<Body = unknown> {
  readonly headers: Record<string, string>;
  /** `Set-Cookie` values, each sent as its own header. */
  readonly cookies: string[] = [];
  /** The error this reply answers with problem details, so middleware can read it. */
  readonly error?: HttpError;

  constructor(
    readonly status: number,
    readonly body: Body,
    headers: Record<string, string> = {},
  ) {
    this.headers = headers;
  }

  /** Sets a header (names are lower-cased) and returns this reply. */
  header(name: string, value: string): this {
    this.headers[name.toLowerCase()] = value;
    return this;
  }

  /** Sets a cookie, `HttpOnly`, `Secure` and `SameSite=Lax` by default. */
  cookie(name: string, value: string, options?: CookieOptions): this {
    this.cookies.push(serializeCookie(name, value, options));
    return this;
  }

  /** Deletes a cookie. Pass the `path` and `domain` it was set with. */
  clearCookie(
    name: string,
    options: Pick<
      CookieOptions,
      'path' | 'domain' | 'secure' | 'sameSite'
    > = {},
  ): this {
    this.cookies.push(
      serializeCookie(name, '', {
        ...options,
        maxAge: 0,
        expires: new Date(0),
      }),
    );
    return this;
  }
}

export function reply<Body>(
  status: number,
  body: Body,
  headers?: Record<string, string>,
): Reply<Body> {
  return new Reply(status, body, lowerCaseKeys(headers));
}

export function ok<Body>(body: Body): Reply<Body> {
  return new Reply(200, body);
}

/** 201 Created, with a `location` header when given. */
export function created<Body>(body: Body, location?: string): Reply<Body> {
  return new Reply(201, body, location === undefined ? {} : { location });
}

/** 202 Accepted. */
export function accepted<Body>(body: Body): Reply<Body> {
  return new Reply(202, body);
}

/** 204 No Content. */
export function noContent(): Reply<undefined> {
  return new Reply(204, undefined);
}

/** A redirect, 302 by default. */
export function redirect(
  location: string,
  status: 301 | 302 | 303 | 307 | 308 = 302,
): Reply<undefined> {
  return new Reply(status, undefined, { location });
}

function lowerCaseKeys(
  headers: Record<string, string> | undefined,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    result[name.toLowerCase()] = value;
  }
  return result;
}
