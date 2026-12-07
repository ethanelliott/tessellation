import type { SQLInputValue } from 'node:sqlite';

export function toParameter(value: unknown, index: number): SQLInputValue {
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    typeof value === 'string' ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  throw new TypeError(
    `Query parameter ${index + 1} is ${typeof value}; use null for a missing value.`,
  );
}
