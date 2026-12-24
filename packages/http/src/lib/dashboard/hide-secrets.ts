import { REDACTED, redactSecrets } from '@tessellation/core/integration';

const SECRET_NAME =
  /(?:secret|password|passwd|passphrase|token|key|credential|salt|pepper|dsn)s?$/i;

export function hideSecrets(
  section: string,
  value: unknown,
  redactedKeys: readonly string[] = [],
): unknown {
  return redactSecrets({ [section]: hidden(value) }, redactedKeys)[section];
}

function hidden(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(hidden);
  }
  if (!isPlainObject(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, entry]) => [
      name,
      SECRET_NAME.test(name) && isSet(entry) ? REDACTED : hidden(entry),
    ]),
  );
}

function isSet(value: unknown): boolean {
  return (
    value !== undefined &&
    value !== null &&
    value !== '' &&
    typeof value !== 'boolean'
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
