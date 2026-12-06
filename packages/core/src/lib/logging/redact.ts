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
];

const MAX_DEPTH = 8;

export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_]/g, '');
}

export function redactFields(
  fields: LogFields,
  keys: ReadonlySet<string>,
): LogFields {
  return redactObject(fields, keys, 0) as LogFields;
}

function redactValue(
  value: unknown,
  keys: ReadonlySet<string>,
  depth: number,
): unknown {
  if (typeof value !== 'object' || value === null || depth >= MAX_DEPTH) {
    return value;
  }
  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    for (let index = 0; index < value.length; index += 1) {
      const item: unknown = value[index];
      const redacted = redactValue(item, keys, depth + 1);
      if (redacted !== item) {
        copy ??= [...value];
        copy[index] = redacted;
      }
    }
    return copy ?? value;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }
  return redactObject(value as Record<string, unknown>, keys, depth);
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
      ? value === undefined || value === null || value === ''
        ? value
        : REDACTED
      : redactValue(value, keys, depth + 1);
    if (redacted !== value) {
      copy ??= { ...object };
      copy[key] = redacted;
    }
  }
  return copy ?? object;
}
