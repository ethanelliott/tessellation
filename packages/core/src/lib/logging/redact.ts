import { isPlainObject } from '../util/objects.js';
import type { LogFields } from './format.js';

/** What a redacted value is replaced with. */
export const REDACTED = '[Redacted]';

/** Field names redacted by default, compared without case, `-` or `_`. */
export const DEFAULT_REDACTED_KEYS: readonly string[] = [
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'password',
  'passwd',
  'passphrase',
  'secret',
  'client_secret',
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'api_key',
  'x-api-key',
  'private_key',
  'session_id',
  'jwt',
  'credential',
  'credentials',
  'connection_string',
  'database_url',
  'dsn',
];

const URL_CREDENTIALS = /(?<![\w+.-])([\w+.-]+:\/\/[^\s:/@]*:)[^\s/@]+@/g;

const JSON_WEB_TOKEN =
  /(?<=^|[^\w-]|%[\dA-Fa-f]{2})eyJ[\w-]*\.eyJ[\w-]*\.[\w-]*/g;

export function scrubText(text: string): string {
  const withoutTokens = text.includes('eyJ')
    ? text.replace(JSON_WEB_TOKEN, REDACTED)
    : text;
  return withoutTokens.includes('://')
    ? withoutTokens.replace(URL_CREDENTIALS, `$1${REDACTED}@`)
    : withoutTokens;
}

const MAX_DEPTH = 8;

const MAX_CACHED_KEYS = 1024;
const normalizedKeys = new Map<string, string>();

function normalizeKey(key: string): string {
  const cached = normalizedKeys.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const normalized = key.toLowerCase().replace(/[-_]/g, '');
  if (normalizedKeys.size === MAX_CACHED_KEYS) {
    normalizedKeys.clear();
  }
  normalizedKeys.set(key, normalized);
  return normalized;
}

export function redactFields(
  fields: LogFields,
  keys: ReadonlySet<string>,
): LogFields {
  return redactObject(fields, keys, 0);
}

/** Masks what the default redacted keys and `keys` name, however deep, passwords in URLs and JWTs. */
export function redactSecrets(
  fields: LogFields,
  keys: readonly string[] = [],
): LogFields {
  return redactFields(fields, redactedKeys(keys));
}

export function redactedKeys(keys: readonly string[]): ReadonlySet<string> {
  return new Set([...DEFAULT_REDACTED_KEYS, ...keys].map(normalizeKey));
}

function redactValue(
  value: unknown,
  keys: ReadonlySet<string>,
  depth: number,
): unknown {
  if (typeof value === 'string') {
    return scrubText(value);
  }
  if (typeof value !== 'object' || value === null || depth >= MAX_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    let copy: unknown[] | undefined;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const redacted = redactValue(item, keys, depth + 1);
      if (redacted !== item) {
        copy ??= [...items];
        copy[index] = redacted;
      }
    }
    return copy ?? value;
  }
  if (value instanceof Error) {
    return redactError(value, keys, depth);
  }
  return isPlainObject(value) ? redactObject(value, keys, depth) : value;
}

const ERROR_PROPERTIES = ['message', 'stack', 'cause', 'errors'];

function redactError(
  error: Error,
  keys: ReadonlySet<string>,
  depth: number,
): Error {
  const names = new Set([...ERROR_PROPERTIES, ...Object.keys(error)]);
  const values: Record<string, unknown> = {};
  for (const name of names) {
    if (Object.hasOwn(error, name)) {
      values[name] = Reflect.get(error, name);
    }
  }
  const redacted = redactObject(values, keys, depth);
  return redacted === values ? error : copyError(error, redacted);
}

function copyError(
  error: Error,
  values: Readonly<Record<string, unknown>>,
): Error {
  const properties = Object.getOwnPropertyDescriptors(error);
  for (const [name, value] of Object.entries(values)) {
    Reflect.set(properties, name, {
      value,
      enumerable: Object.prototype.propertyIsEnumerable.call(error, name),
      configurable: true,
      writable: true,
    });
  }
  const copy: unknown = Object.create(
    Reflect.getPrototypeOf(error),
    properties,
  );
  return copy instanceof Error ? copy : error;
}

function redactObject(
  object: Record<string, unknown>,
  keys: ReadonlySet<string>,
  depth: number,
): Record<string, unknown> {
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(object)) {
    const value = object[key];
    const redacted = keys.has(normalizeKey(key))
      ? mask(value)
      : redactValue(value, keys, depth + 1);
    if (redacted !== value) {
      copy ??= { ...object };
      copy[key] = redacted;
    }
  }
  return copy ?? object;
}

function mask(value: unknown): unknown {
  return value === undefined || value === null || value === ''
    ? value
    : REDACTED;
}
