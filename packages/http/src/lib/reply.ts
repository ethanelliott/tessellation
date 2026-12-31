import { type CookieOptions, serializeCookie } from './cookies.js';
import type { HttpError } from './errors.js';

/** The headers and cookies a `Reply` starts with. */
export interface ReplyInit {
  readonly headers?: Readonly<Record<string, string>>;
  /** `Set-Cookie` values, each sent as its own header. */
  readonly cookies?: readonly string[];
}

/**
 * A response with an explicit status and headers. `Status` is the literal
 * status where it is known, so a route's handler can only return the
 * statuses its `response` declares.
 *
 * A reply is immutable: `header()`, `cookie()` and `clearCookie()` return a
 * copy, so middleware never changes a reply it did not make.
 */
export class Reply<Body = unknown, Status extends number = number> {
  /** The headers, with lower-case names. */
  readonly headers: Readonly<Record<string, string>>;
  /** `Set-Cookie` values, each sent as its own header. */
  readonly cookies: readonly string[];
  /** The error this reply answers with problem details, so middleware can read it. */
  readonly error?: HttpError;

  constructor(
    readonly status: Status,
    readonly body: Body,
    { headers = {}, cookies = [] }: ReplyInit = {},
  ) {
    this.headers = lowerCaseKeys(headers);
    this.cookies = cookies;
  }

  /** A copy of this reply with a header set (names are lower-cased). */
  header(name: string, value: string): this {
    return this.with({
      headers: { ...this.headers, [name.toLowerCase()]: value },
    });
  }

  /** A copy of this reply that sets a cookie, `HttpOnly`, `Secure` and `SameSite=Lax` by default. */
  cookie(name: string, value: string, options?: CookieOptions): this {
    return this.with({
      cookies: [...this.cookies, serializeCookie(name, value, options)],
    });
  }

  /** A copy of this reply that deletes a cookie. Pass the `path` and `domain` it was set with. */
  clearCookie(
    name: string,
    options: Pick<
      CookieOptions,
      'path' | 'domain' | 'secure' | 'sameSite'
    > = {},
  ): this {
    return this.cookie(name, '', {
      ...options,
      maxAge: 0,
      expires: new Date(0),
    });
  }

  private with(changes: Partial<Pick<Reply, 'headers' | 'cookies'>>): this {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a copy made from this reply's own prototype has this reply's type
    const copy = Object.create(Reflect.getPrototypeOf(this)) as this;
    return Object.assign(copy, this, changes);
  }
}

/** A reply with any status, and headers when given. */
export function reply<Body, const Status extends number>(
  status: Status,
  body: Body,
  headers?: Readonly<Record<string, string>>,
): Reply<Body, Status> {
  return new Reply(status, body, { headers });
}

/** 201 Created, with a `location` header when given. */
export function created<Body>(body: Body, location?: string): Reply<Body, 201> {
  return new Reply(201, body, {
    headers: location === undefined ? {} : { location },
  });
}

/** 204 No Content. */
export function noContent(): Reply<undefined, 204> {
  return new Reply(204, undefined);
}

/** A status that sends a redirect. */
export type RedirectStatus = 301 | 302 | 303 | 307 | 308;

/** A redirect to `location` with the given status. */
export function redirect<const Status extends RedirectStatus>(
  location: string,
  status: Status,
): Reply<undefined, Status> {
  return new Reply(status, undefined, { headers: { location } });
}

function lowerCaseKeys(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    result[name.toLowerCase()] = value;
  }
  return result;
}
