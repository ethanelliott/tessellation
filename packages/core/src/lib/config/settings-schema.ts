import { isPlainObject } from '../util/objects.js';
import type {
  StandardSchemaIssue,
  StandardSchemaV1,
} from './standard-schema.js';

type Parse<T> = (
  value: unknown,
  path: readonly PropertyKey[],
  issues: StandardSchemaIssue[],
) => T | undefined;

/**
 * Parses one setting, pushing an issue and returning undefined on failure.
 * `In` is what code may pass for it; `HasDefault` and `IsRequired` mark a
 * setting that is always present once parsed.
 */
export interface FieldParser<
  T,
  In = T,
  HasDefault extends boolean = boolean,
  IsRequired extends boolean = boolean,
> {
  (
    value: unknown,
    path: readonly PropertyKey[],
    issues: StandardSchemaIssue[],
  ): T | undefined;
  /** Whether a missing value is filled in by `default()`. */
  readonly hasDefault: HasDefault;
  /** Whether a missing value is an error, after `required()`. */
  readonly isRequired: IsRequired;
  /** The same setting, `value` when it is missing. */
  default: (value: In) => FieldParser<T, In, true, false>;
  /** The same setting, an error when it is missing. */
  required: () => FieldParser<T, In, false, true>;
}

type AnyField = FieldParser<unknown, never>;
/** Settings by name, as `defineConfig()` and `settings.nested()` take them. */
export type Shape = Record<string, AnyField>;
type Simplify<T> = { [K in keyof T]: T[K] } & {};
type OutputOf<F> = F extends FieldParser<infer T, never> ? T : never;
type InputOf<F> = F extends { default: (value: infer In) => unknown }
  ? In
  : never;
type PresentKeys<S extends Shape> = {
  [K in keyof S]: S[K] extends { hasDefault: true } | { isRequired: true }
    ? K
    : never;
}[keyof S];

/** The parsed settings of a shape: settings with a default, and required ones, are always present. */
export type Settings<S extends Shape> = Simplify<
  { -readonly [K in PresentKeys<S>]: OutputOf<S[K]> } & {
    -readonly [K in Exclude<keyof S, PresentKeys<S>>]?: OutputOf<S[K]>;
  }
>;

/** What code may pass for a shape: every setting optional. */
export type SettingsInput<S extends Shape> = {
  [K in keyof S]?: InputOf<S[K]>;
};

/** A length of time: milliseconds, or text such as `500ms`, `5s`, `1m`, `2h` or `180d`. */
export type Duration = number | `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`;

/** A number of bytes, or text such as `64kb` or `1gb` (binary units). */
export type Size =
  number | `${number}${'b' | 'kb' | 'mb' | 'gb' | 'B' | 'KB' | 'MB' | 'GB'}`;

/**
 * A custom setting from a parse function.
 *
 * ```ts
 * const ratio = settings.field<number, number>((value, path, issues) => ...);
 * ```
 */
export function field<T, In = T>(parse: Parse<T>): FieldParser<T, In, false> {
  return fieldParser(parse, parse, { hasDefault: false, isRequired: false });
}

function fieldParser<
  T,
  In,
  HasDefault extends boolean,
  IsRequired extends boolean,
>(
  parse: Parse<T>,
  parser: Parse<T>,
  presence: { hasDefault: HasDefault; isRequired: IsRequired },
): FieldParser<T, In, HasDefault, IsRequired> {
  return Object.assign(parser.bind(undefined), {
    ...presence,
    default: (value: In) =>
      fieldParser<T, In, true, false>(parse, withDefault(parse, value), {
        hasDefault: true,
        isRequired: false,
      }),
    required: () =>
      fieldParser<T, In, false, true>(parse, required(parse), {
        hasDefault: false,
        isRequired: true,
      }),
  });
}

function withDefault<T>(parse: Parse<T>, fallback: unknown): Parse<T> {
  const parsed = parseDefault(parse, fallback);
  return (value, path, issues) =>
    value === undefined ? copyOf(parsed) : parse(value, path, issues);
}

function copyOf<T>(value: T): T {
  return typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !isPlainObject(value)
    ? value
    : structuredClone(value);
}

function parseDefault<T>(parse: Parse<T>, value: unknown): T {
  const issues: StandardSchemaIssue[] = [];
  const parsed = parse(value, [], issues);
  if (parsed === undefined) {
    throw new TypeError(
      `Invalid default ${JSON.stringify(value)}: ${issues.map((issue) => issue.message).join(' ')}`,
    );
  }
  return parsed;
}

function required<T>(parse: Parse<T>): Parse<T> {
  return (value, path, issues) => {
    const parsed = parse(value, path, issues);
    if (parsed === undefined && value === undefined) {
      fail(issues, path, 'Expected a value.');
    }
    return parsed;
  };
}

export function settingsSchema<S extends Shape>(
  shape: S,
): StandardSchemaV1<SettingsInput<S>, Settings<S>> {
  return {
    '~standard': {
      version: 1,
      vendor: 'tessellation',
      validate: (value) => validateShape(shape, value),
    },
  };
}

type ShapeResult<S extends Shape> =
  | { value: Settings<S>; issues?: undefined }
  | { issues: readonly StandardSchemaIssue[] };

function validateShape<S extends Shape>(
  shape: S,
  value: unknown,
): ShapeResult<S> {
  const given = value ?? {};
  if (!isPlainObject(given)) {
    return { issues: [{ message: 'Expected a mapping.' }] };
  }

  const issues: StandardSchemaIssue[] = [];
  const settings: Record<string, unknown> = {};

  const keys = new Set([...Object.keys(given), ...Object.keys(shape)]);
  for (const key of keys) {
    if (!Object.hasOwn(shape, key)) {
      issues.push({ message: 'Unknown key.', path: [key] });
      continue;
    }
    const parsed = shape[key](given[key], [key], issues);
    if (parsed !== undefined) {
      settings[key] = parsed;
    }
  }

  return issues.length > 0
    ? { issues }
    : // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- each key was parsed by its own field parser.
      { value: settings as Settings<S> };
}

function fail(
  issues: StandardSchemaIssue[],
  path: readonly PropertyKey[],
  message: string,
): undefined {
  issues.push({ message, path });
  return undefined;
}

function optional<T>(parse: Parse<T>): Parse<T> {
  return (value, path, issues) =>
    value === undefined ? undefined : parse(value, path, issues);
}

const UNITS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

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

/** A duration such as `5000`, `"500ms"`, `"5s"` or `"180d"`, parsed into milliseconds. */
export function duration(): FieldParser<number, Duration, false> {
  return field<number, Duration>(
    optional(
      (value, path, issues) =>
        parseDuration(value) ??
        fail(
          issues,
          path,
          'Expected a duration such as 5000, "500ms", "5s" or "1m".',
        ),
    ),
  );
}

export function integer(
  min: number,
  max: number,
): FieldParser<number, number, false> {
  return field<number>(
    optional((value, path, issues) => {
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
      return;
    }),
  );
}

export function string(
  pattern?: RegExp,
  description = 'a string',
): FieldParser<string, string, false> {
  return field<string>(
    optional((value, path, issues) =>
      typeof value === 'string' &&
      (pattern === undefined || pattern.test(value))
        ? value
        : fail(issues, path, `Expected ${description}.`),
    ),
  );
}

export function oneOf<const T extends string>(
  values: readonly T[],
): FieldParser<T, T, false> {
  const allowed = new Set<unknown>(values);
  const isAllowed = (value: unknown): value is T => allowed.has(value);
  return field<T>(
    optional((value, path, issues) =>
      isAllowed(value)
        ? value
        : fail(issues, path, `Expected one of: ${values.join(', ')}.`),
    ),
  );
}

export function record<T, In>(
  parseValue: FieldParser<T, In>,
): FieldParser<Record<string, T>, Readonly<Record<string, In>>, false> {
  return field<Record<string, T>, Readonly<Record<string, In>>>(
    optional((value, path, issues) => {
      if (!isPlainObject(value)) {
        fail(issues, path, 'Expected a mapping.');
        return;
      }

      const result: Record<string, T> = {};
      let ok = true;
      for (const [key, raw] of Object.entries(value)) {
        const parsed = required(parseValue)(raw, [...path, key], issues);
        if (parsed === undefined) {
          ok = false;
        } else {
          result[key] = parsed;
        }
      }
      return ok ? result : undefined;
    }),
  );
}

/** Accepts `true`/`false`, including as strings from placeholders. */
export function boolean(): FieldParser<boolean, boolean, false> {
  return field<boolean>(
    optional((value, path, issues) => {
      if (typeof value === 'boolean') {
        return value;
      }
      if (value === 'true' || value === 'false') {
        return value === 'true';
      }
      fail(issues, path, 'Expected true or false.');
      return;
    }),
  );
}

const SIZE_UNITS: Record<string, number> = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
};

/**
 * Milliseconds from a `Duration`. `Infinity` passes through; anything else
 * that is not a duration throws a `TypeError` naming the option.
 *
 * ```ts
 * const ttl = settings.toMilliseconds(options.ttl ?? '1m', 'provideCache() ttl');
 * ```
 */
export function toMilliseconds(value: Duration, name: string): number {
  if (value === Number.POSITIVE_INFINITY) {
    return value;
  }
  const ms = parseDuration(value);
  if (ms === undefined) {
    throw new TypeError(
      `Invalid ${name} ${describe(value)}: use milliseconds or a duration such as "5s".`,
    );
  }
  return ms;
}

/** Bytes from a `Size`, throwing a `TypeError` naming the option if it is not one. */
export function toBytes(value: Size, name: string): number {
  const bytes = parseSize(value);
  if (bytes === undefined) {
    throw new TypeError(
      `Invalid ${name} ${describe(value)}: use bytes or a size such as "64kb".`,
    );
  }
  return bytes;
}

function describe(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function parseSize(value: unknown): number | undefined {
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

/** A size such as `512`, `"64kb"` or `"1gb"` (binary units), parsed into bytes. */
export function size(): FieldParser<number, Size, false> {
  return field<number, Size>(
    optional(
      (value, path, issues) =>
        parseSize(value) ??
        fail(issues, path, 'Expected a size such as 1024, "64kb" or "1mb".'),
    ),
  );
}

/** A nested mapping with its own settings; unknown keys are rejected. */
export function nested<S extends Shape>(
  shape: S,
): FieldParser<Settings<S>, SettingsInput<S>, false> {
  return field<Settings<S>, SettingsInput<S>>(
    optional((value, path, issues) => {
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
    }),
  );
}

/** A list, also given as comma-separated text such as `${env:ALLOWED_ORIGINS}`. */
export function list<T, In>(
  parseItem: FieldParser<T, In>,
): FieldParser<T[], readonly In[] | string, false> {
  return field<T[], readonly In[] | string>(
    optional((value, path, issues) => {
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
        const parsed = required(parseItem)(item, [...path, index], issues);
        if (parsed === undefined) {
          ok = false;
        } else {
          result.push(parsed);
        }
      }
      return ok ? result : undefined;
    }),
  );
}
