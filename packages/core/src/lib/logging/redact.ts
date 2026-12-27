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

const URL_CREDENTIALS =
  /(?<![\w+.-])([\w+.-]+:\/\/(?!\[)[^\s:/@]*:)(?:[^\s/@]*|(?!\d{1,5}[/?#])(?:(?!:\/\/)[^\s@"'<>])+)(?:@[^\s/@"'<>]*)*@/g;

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

const CIRCULAR = '[Circular]';
const TOO_DEEP = '[Too deep]';
const MAX_DEPTH = 100;

interface Visit {
  readonly keys: ReadonlySet<string>;
  readonly seen: Map<object, unknown>;
  readonly depth: number;
}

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
  return redactObject(fields, { keys, seen: new Map(), depth: 0 });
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

function redactValue(value: unknown, visit: Visit): unknown {
  if (typeof value === 'string') {
    return scrubText(value);
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if (ArrayBuffer.isView(value)) {
    return value;
  }
  const { seen, depth } = visit;
  if (depth === MAX_DEPTH) {
    return TOO_DEEP;
  }
  if (!seen.has(value)) {
    seen.set(value, CIRCULAR);
    seen.set(value, redactContents(value, { ...visit, depth: depth + 1 }));
  }
  return seen.get(value);
}

function redactContents(value: object, visit: Visit): unknown {
  if (value instanceof Error) {
    return redactError(value, visit);
  }
  const json = jsonOf(value);
  if (json instanceof Error) {
    return redactError(json, visit);
  }
  if (typeof json === 'object' && json !== null) {
    const redacted = redactEntries(json, visit);
    return redacted === json ? value : redacted;
  }
  const redacted = redactValue(json, visit);
  return redacted === json ? value : redacted;
}

function jsonOf(value: object): unknown {
  if (!('toJSON' in value) || typeof value.toJSON !== 'function') {
    return value;
  }
  try {
    return Reflect.apply(value.toJSON, value, ['']);
  } catch (error) {
    return new Error('toJSON() of a logged value failed.', { cause: error });
  }
}

function redactEntries(value: object, visit: Visit): object {
  if (Array.isArray(value)) {
    return redactItems(value, visit);
  }
  const values: Record<string, unknown> = { ...value };
  const redacted = redactObject(values, visit);
  if (redacted === values) {
    return value;
  }
  return isPlainObject(value) || 'toJSON' in value
    ? redacted
    : copyWith(value, redacted);
}

function redactItems(
  items: readonly unknown[],
  visit: Visit,
): readonly unknown[] {
  let copy: unknown[] | undefined;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const redacted = redactValue(item, visit);
    if (redacted !== item) {
      copy ??= [...items];
      copy[index] = redacted;
    }
  }
  return copy ?? items;
}

const ERROR_PROPERTIES = ['message', 'stack', 'cause', 'errors'];

function redactError(error: Error, visit: Visit): object {
  const names = new Set([...ERROR_PROPERTIES, ...Object.keys(error)]);
  const values: Record<string, unknown> = {};
  for (const name of names) {
    if (Object.hasOwn(error, name)) {
      values[name] = Reflect.get(error, name);
    }
  }
  const redacted = redactObject(values, visit);
  return redacted === values ? error : copyWith(error, redacted);
}

function copyWith(
  original: object,
  values: Readonly<Record<string, unknown>>,
): object {
  const properties = Object.getOwnPropertyDescriptors(original);
  for (const [name, value] of Object.entries(values)) {
    Reflect.set(properties, name, {
      value,
      enumerable: Object.prototype.propertyIsEnumerable.call(original, name),
      configurable: true,
      writable: true,
    });
  }
  const copy: object = Object.defineProperties({}, properties);
  Reflect.setPrototypeOf(copy, Reflect.getPrototypeOf(original));
  return copy;
}

function redactObject(
  object: Record<string, unknown>,
  visit: Visit,
): Record<string, unknown> {
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(object)) {
    const value = object[key];
    const redacted = visit.keys.has(normalizeKey(key))
      ? mask(value)
      : redactValue(value, visit);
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
