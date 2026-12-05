/** RFC 6265 cookie names are HTTP tokens. */
const COOKIE_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Attribute values (path, domain): printable ASCII without space, `,` or `;`. */
const ATTRIBUTE_VALUE = /^[\x21-\x2b\x2d-\x3a\x3c-\x7e]+$/;

export interface CookieOptions {
  /** Lifetime in milliseconds (written as `Max-Age` in seconds). Omit for a session cookie. */
  maxAge?: number;
  /** Absolute expiry; prefer `maxAge`. */
  expires?: Date;
  /** Defaults to `/`. */
  path?: string;
  /** Share the cookie with subdomains of this domain. Defaults to the host only. */
  domain?: string;
  /** Hide the cookie from JavaScript. Defaults to true. */
  httpOnly?: boolean;
  /** Send the cookie over HTTPS only (and http://localhost). Defaults to true. */
  secure?: boolean;
  /** Defaults to `lax`. `none` requires `secure`. */
  sameSite?: 'strict' | 'lax' | 'none';
  /** CHIPS: keep the cookie per top-level site, for third-party contexts. Requires `secure`. */
  partitioned?: boolean;
}

/**
 * A `Set-Cookie` header value. The value is percent-encoded, so any string
 * round-trips through `parseCookies`. Defaults are the safe ones: `HttpOnly`,
 * `Secure`, `SameSite=Lax` and `Path=/`.
 */
export function serializeCookie(
  name: string,
  value: string,
  options: CookieOptions = {},
): string {
  if (!COOKIE_NAME.test(name)) {
    throw new TypeError(`Invalid cookie name "${name}".`);
  }
  const secure = options.secure ?? true;
  const sameSite = options.sameSite ?? 'lax';
  if (sameSite === 'none' && !secure) {
    throw new TypeError(
      `Cookie "${name}" uses SameSite=None, which browsers only accept with secure: true.`,
    );
  }
  if (options.partitioned === true && !secure) {
    throw new TypeError(
      `Cookie "${name}" is partitioned, which requires secure: true.`,
    );
  }

  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (options.maxAge !== undefined) {
    if (!Number.isFinite(options.maxAge)) {
      throw new TypeError(`Cookie "${name}" needs a finite maxAge.`);
    }
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge / 1000))}`);
  }
  if (options.expires !== undefined) {
    if (Number.isNaN(options.expires.getTime())) {
      throw new TypeError(`Cookie "${name}" has an invalid expires date.`);
    }
    parts.push(`Expires=${options.expires.toUTCString()}`);
  }
  parts.push(`Path=${attribute(name, 'path', options.path ?? '/')}`);
  if (options.domain !== undefined) {
    parts.push(`Domain=${attribute(name, 'domain', options.domain)}`);
  }
  if (options.httpOnly ?? true) {
    parts.push('HttpOnly');
  }
  if (secure) {
    parts.push('Secure');
  }
  parts.push(`SameSite=${sameSite[0]?.toUpperCase()}${sameSite.slice(1)}`);
  if (options.partitioned === true) {
    parts.push('Partitioned');
  }
  return parts.join('; ');
}

function attribute(cookie: string, name: string, value: string): string {
  if (!ATTRIBUTE_VALUE.test(value)) {
    throw new TypeError(
      `Cookie "${cookie}" has an invalid ${name} "${value}".`,
    );
  }
  return value;
}

/**
 * Parses a `Cookie` request header into names and (percent-decoded) values.
 * The first of repeated names wins, as browsers send the most specific
 * cookie first. Malformed pairs are skipped.
 */
export function parseCookies(
  header: string | undefined,
): Record<string, string> {
  const cookies: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  if (header === undefined || header === '') {
    return cookies;
  }
  for (const pair of header.split(';')) {
    const equals = pair.indexOf('=');
    if (equals === -1) {
      continue;
    }
    const name = pair.slice(0, equals).trim();
    if (name === '' || name in cookies) {
      continue;
    }
    let value = pair.slice(equals + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    cookies[name] = decode(value);
  }
  return cookies;
}

function decode(value: string): string {
  if (!value.includes('%')) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
