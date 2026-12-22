import { isJsonObject } from './json.js';
import type { Matcher } from './match-schema.js';

export type Projection = (value: unknown) => unknown;

export function hasToJson(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'toJSON' in value &&
    typeof value.toJSON === 'function'
  );
}

function isContainer(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !hasToJson(value);
}

function choose(
  value: unknown,
  matchers: readonly Matcher[],
  options: readonly (Projection | undefined)[],
): unknown {
  if (!isContainer(value)) {
    return value;
  }
  const matching = options.filter((_, index) => matchers[index](value));
  if (matching.includes(undefined)) {
    return value;
  }
  return mergeAll(value, matching.length > 0 ? matching : options);
}

function mergeAll(
  value: unknown,
  options: readonly (Projection | undefined)[],
): unknown {
  if (!isContainer(value)) {
    return value;
  }
  const projected = options
    .map((project) => project?.(value))
    .filter((result) => result !== undefined && result !== value);
  return projected.length === 0 ? value : projected.reduce(merge);
}

function merge(first: unknown, second: unknown): unknown {
  if (first === second || !isContainer(first) || !isContainer(second)) {
    return first;
  }
  if (Array.isArray(first) && Array.isArray(second)) {
    const others: readonly unknown[] = second;
    return first.map((item, index) => merge(item, others[index]));
  }
  if (!isJsonObject(first) || !isJsonObject(second)) {
    return first;
  }
  const merged = new Map(Object.entries(first));
  for (const [key, value] of Object.entries(second)) {
    merged.set(key, merged.has(key) ? merge(merged.get(key), value) : value);
  }
  return Object.fromEntries(merged);
}

function mapValues(
  value: unknown,
  project: (key: string, value: unknown) => unknown,
): unknown {
  return isJsonObject(value) && !hasToJson(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, project(key, item)]),
      )
    : value;
}

function mapItems(
  value: unknown,
  first: readonly (Projection | undefined)[],
  rest: Projection | undefined,
): unknown {
  return Array.isArray(value)
    ? value.map((item: unknown, index) => {
        const project = index < first.length ? first[index] : rest;
        return project === undefined ? item : project(item);
      })
    : value;
}

export const projections = { choose, mergeAll, mapItems, mapValues };
