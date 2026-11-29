/**
 * Internal helpers for core's own config sections, which cannot depend on a
 * schema library. Values from placeholders are strings, so numeric fields
 * accept numeric strings.
 */
import { isPlainObject } from './loader.js';
import type {
  StandardSchemaIssue,
  StandardSchemaV1,
} from './standard-schema.js';

/** Parses one field; returns undefined after pushing an issue on failure. */
export type FieldParser<T> = (
  value: unknown,
  path: readonly PropertyKey[],
  issues: StandardSchemaIssue[],
) => T | undefined;

type Parsed<P> = P extends FieldParser<infer T> ? T : never;

export type Settings<Shape extends Record<string, FieldParser<unknown>>> = {
  -readonly [K in keyof Shape]?: Parsed<Shape[K]>;
};

/**
 * A mapping whose keys are all optional. A missing section is `{}`; unknown
 * keys are rejected.
 */
export function settingsSchema<
  Shape extends Record<string, FieldParser<unknown>>,
>(shape: Shape): StandardSchemaV1<unknown, Settings<Shape>> {
  return {
    '~standard': {
      version: 1,
      vendor: 'tessellation',
      validate(value) {
        if (value === undefined || value === null) {
          return { value: {} };
        }
        if (!isPlainObject(value)) {
          return { issues: [{ message: 'Expected a mapping.' }] };
        }

        const issues: StandardSchemaIssue[] = [];
        const settings: Record<string, unknown> = {};

        for (const [key, raw] of Object.entries(value)) {
          const parse = shape[key];
          if (parse === undefined) {
            issues.push({ message: 'Unknown key.', path: [key] });
            continue;
          }
          const parsed = parse(raw, [key], issues);
          if (parsed !== undefined) {
            settings[key] = parsed;
          }
        }

        return issues.length > 0
          ? { issues }
          : { value: settings as Settings<Shape> };
      },
    },
  };
}

function fail(
  issues: StandardSchemaIssue[],
  path: readonly PropertyKey[],
  message: string,
): undefined {
  issues.push({ message, path });
  return undefined;
}

const UNITS: Record<string, number> = { ms: 1, s: 1000, m: 60_000 };

/**
 * Parses a duration in milliseconds: a non-negative number, or a string such
 * as `"5000"`, `"500ms"`, `"5s"` or `"1m"`.
 */
export function parseDuration(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  if (typeof value === 'string') {
    const match = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m)?\s*$/.exec(value);
    if (match !== null) {
      return Number(match[1]) * (UNITS[match[2] ?? 'ms'] as number);
    }
  }

  return undefined;
}

export function duration(): FieldParser<number> {
  return (value, path, issues) =>
    parseDuration(value) ??
    fail(
      issues,
      path,
      'Expected a duration such as 5000, "500ms", "5s" or "1m".',
    );
}

export function integer(min: number, max: number): FieldParser<number> {
  return (value, path, issues) => {
    const number =
      typeof value === 'string' && /^\s*-?\d+\s*$/.test(value)
        ? Number(value)
        : value;
    return typeof number === 'number' &&
      Number.isInteger(number) &&
      number >= min &&
      number <= max
      ? number
      : fail(issues, path, `Expected an integer from ${min} to ${max}.`);
  };
}

export function string(
  pattern?: RegExp,
  description = 'a string',
): FieldParser<string> {
  return (value, path, issues) =>
    typeof value === 'string' && (pattern === undefined || pattern.test(value))
      ? value
      : fail(issues, path, `Expected ${description}.`);
}

export function oneOf<const T extends string>(
  values: readonly T[],
): FieldParser<T> {
  return (value, path, issues) =>
    typeof value === 'string' && (values as readonly string[]).includes(value)
      ? (value as T)
      : fail(issues, path, `Expected one of: ${values.join(', ')}.`);
}

export function record<T>(
  parseValue: FieldParser<T>,
): FieldParser<Record<string, T>> {
  return (value, path, issues) => {
    if (!isPlainObject(value)) {
      return fail(issues, path, 'Expected a mapping.');
    }

    const result: Record<string, T> = {};
    let ok = true;
    for (const [key, raw] of Object.entries(value)) {
      const parsed = parseValue(raw, [...path, key], issues);
      if (parsed === undefined) {
        ok = false;
      } else {
        result[key] = parsed;
      }
    }
    return ok ? result : undefined;
  };
}
