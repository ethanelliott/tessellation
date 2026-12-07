import { settings } from '@tessellation/core';

const COOKIE_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const ATTRIBUTE_VALUE = /^[\x21-\x2b\x2d-\x3a\x3c-\x7e]+$/;

export interface CookieOptions {
  /** Lifetime, such as `30d` (written as `Max-Age` in seconds). Omit for a session cookie. */
  maxAge?: settings.Duration;
  /** Absolute expiry; prefer `maxAge`. */
  expires?: Date;
  /** Defaults to `/`. */
  path?: string;
  /** Share the cookie with subdomains of this domain. Defaults to the host only. */
  domain?: string;
  /** Hide the cookie from JavaScript. Defaults to true. */
  httpOnly?: boolean;
  /** Send the cookie over HTTPS only. Defaults to true. */
  secure?: boolean;
  /** Defaults to `lax`. `none` requires `secure`. */
  sameSite?: 'strict' | 'lax' | 'none';
  /** Partition the cookie per top-level site (CHIPS). Requires `secure`. */
  partitioned?: boolean;
}

/** A `Set-Cookie` header value, percent-encoded, `HttpOnly`, `Secure` and `SameSite=Lax` by default. */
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
  parts.push(...lifetime(name, options));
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
  parts.push(
    `SameSite=${sameSite.charAt(0).toUpperCase()}${sameSite.slice(1)}`,
  );
  if (options.partitioned === true) {
    parts.push('Partitioned');
  }
  return parts.join('; ');
}

function lifetime(name: string, options: CookieOptions): string[] {
  const parts: string[] = [];
  if (options.maxAge !== undefined) {
    const ms = settings.toMilliseconds(
      options.maxAge,
      `cookie "${name}" maxAge`,
    );
    if (!Number.isFinite(ms)) {
      throw new TypeError(`Cookie "${name}" needs a finite maxAge.`);
    }
    parts.push(`Max-Age=${Math.floor(ms / 1000)}`);
  }
  if (options.expires !== undefined) {
    if (Number.isNaN(options.expires.getTime())) {
      throw new TypeError(`Cookie "${name}" has an invalid expires date.`);
    }
    parts.push(`Expires=${options.expires.toUTCString()}`);
  }
  return parts;
}

function attribute(cookie: string, name: string, value: string): string {
  if (!ATTRIBUTE_VALUE.test(value)) {
    throw new TypeError(
      `Cookie "${cookie}" has an invalid ${name} "${value}".`,
    );
  }
  return value;
}

/** Parses a `Cookie` header into percent-decoded values. The first of repeated names wins. */
export function parseCookies(
  header: string | undefined,
): Record<string, string> {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- an empty object fits any record; no prototype keeps keys such as __proto__ plain data.
  const cookies = Object.create(null) as Record<string, string>;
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
    // eslint-disable-next-line tessellation/require-error-cause -- a cookie that is not valid percent-encoding is kept as sent.
  } catch {
    return value;
  }
}
