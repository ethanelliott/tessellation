import { isPlainObject } from '../util/objects.js';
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

/** A mapping of optional keys. A missing section is `{}`; unknown keys are rejected. */
export function settingsSchema<
  Shape extends Record<string, FieldParser<unknown>>,
>(shape: Shape): StandardSchemaV1<unknown, Settings<Shape>> {
  return {
    '~standard': {
      version: 1,
      vendor: 'tessellation',
      validate: (value) => validateShape(shape, value),
    },
  };
}

type ShapeResult<Shape extends Record<string, FieldParser<unknown>>> =
  | { value: Settings<Shape>; issues?: undefined }
  | { issues: readonly StandardSchemaIssue[] };

function validateShape<Shape extends Record<string, FieldParser<unknown>>>(
  shape: Shape,
  value: unknown,
): ShapeResult<Shape> {
  if (value === undefined || value === null) {
    return { value: {} };
  }
  if (!isPlainObject(value)) {
    return { issues: [{ message: 'Expected a mapping.' }] };
  }

  const issues: StandardSchemaIssue[] = [];
  const settings: Record<string, unknown> = {};

  for (const [key, raw] of Object.entries(value)) {
    if (!Object.hasOwn(shape, key)) {
      issues.push({ message: 'Unknown key.', path: [key] });
      continue;
    }
    const parsed = shape[key](raw, [key], issues);
    if (parsed !== undefined) {
      settings[key] = parsed;
    }
  }

  return issues.length > 0
    ? { issues }
    : // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each key was parsed by its own field parser.
      { value: settings as Settings<Shape> };
}

function fail(
  issues: StandardSchemaIssue[],
  path: readonly PropertyKey[],
  message: string,
): undefined {
  issues.push({ message, path });
  return undefined;
}

const UNITS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Parses a duration such as `5000`, `"500ms"`, `"5s"` or `"180d"` into milliseconds. */
export function parseDuration(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  if (typeof value === 'string') {
    const match = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?\s*$/.exec(value);
    if (match !== null) {
      return Number(match[1]) * UNITS[match.at(2) ?? 'ms'];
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
    if (
      typeof number === 'number' &&
      Number.isInteger(number) &&
      number >= min &&
      number <= max
    ) {
      return number;
    }
    fail(issues, path, `Expected an integer from ${min} to ${max}.`);
    return undefined;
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
  const allowed = new Set<unknown>(values);
  const isAllowed = (value: unknown): value is T => allowed.has(value);
  return (value, path, issues) =>
    isAllowed(value)
      ? value
      : fail(issues, path, `Expected one of: ${values.join(', ')}.`);
}

export function record<T>(
  parseValue: FieldParser<T>,
): FieldParser<Record<string, T>> {
  return (value, path, issues) => {
    if (!isPlainObject(value)) {
      fail(issues, path, 'Expected a mapping.');
      return;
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

/** Accepts `true`/`false`, including as strings from placeholders. */
export function boolean(): FieldParser<boolean> {
  return (value, path, issues) => {
    if (typeof value === 'boolean') {
      return value;
    }
    if (value === 'true' || value === 'false') {
      return value === 'true';
    }
    fail(issues, path, 'Expected true or false.');
    return undefined;
  };
}

const SIZE_UNITS: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
};

/** Parses a size such as `512`, `"64kb"` or `"1gb"` (binary units) into bytes. */
export function parseSize(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === 'string') {
    const match = /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?\s*$/i.exec(value);
    if (match !== null) {
      const unit = SIZE_UNITS[(match.at(2) ?? 'b').toLowerCase()];
      return Math.floor(Number(match[1]) * unit);
    }
  }
  return undefined;
}

export function size(): FieldParser<number> {
  return (value, path, issues) =>
    parseSize(value) ??
    fail(issues, path, 'Expected a size such as 1024, "64kb" or "1mb".');
}

/** A nested mapping with its own optional keys; unknown keys are rejected. */
export function nested<Shape extends Record<string, FieldParser<unknown>>>(
  shape: Shape,
): FieldParser<Settings<Shape>> {
  return (value, path, issues) => {
    const result = validateShape(shape, value);
    if (result.issues === undefined) {
      return result.value;
    }
    for (const issue of result.issues) {
      issues.push({
        message: issue.message,
        path: [...path, ...(issue.path ?? [])],
      });
    }
    return undefined;
  };
}

/** A list, also given as comma-separated text such as `${env:ALLOWED_ORIGINS}`. */
export function list<T>(parseItem: FieldParser<T>): FieldParser<T[]> {
  return (value, path, issues) => {
    const items =
      typeof value === 'string'
        ? value
            .split(',')
            .map((item) => item.trim())
            .filter((item) => item !== '')
        : value;
    if (!Array.isArray(items)) {
      fail(issues, path, 'Expected a list, or comma-separated text.');
      return;
    }

    const result: T[] = [];
    let ok = true;
    for (const [index, item] of (items as unknown[]).entries()) {
      const parsed = parseItem(item, [...path, index], issues);
      if (parsed === undefined) {
        ok = false;
      } else {
        result.push(parsed);
      }
    }
    return ok ? result : undefined;
  };
}
