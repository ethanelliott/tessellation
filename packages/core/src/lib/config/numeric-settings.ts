import { fail, field, type FieldParser, optional } from './settings-schema.js';

/**
 * A whole number, from `min` to `max` when they are given.
 *
 * ```ts
 * settings.integer().default(3);
 * settings.integer(1, 100).required();
 * ```
 */
export function integer(
  min?: number,
  max?: number,
): FieldParser<number, number, false> {
  return numeric(
    { isText: isIntegerText, accepts: Number.isSafeInteger },
    { kind: 'an integer', min, max },
  );
}

/**
 * A number, from `min` to `max` when they are given.
 *
 * ```ts
 * settings.number(0, 1).default(0.5);
 * ```
 */
export function number(
  min?: number,
  max?: number,
): FieldParser<number, number, false> {
  return numeric(
    { isText: isNotBlank, accepts: Number.isFinite },
    { kind: 'a number', min, max },
  );
}

interface NumericForm {
  readonly isText: (text: string) => boolean;
  readonly accepts: (value: unknown) => boolean;
}

interface NumericRange {
  readonly kind: string;
  readonly min: number | undefined;
  readonly max: number | undefined;
}

function isIntegerText(text: string): boolean {
  return /^\s*-?\d+\s*$/.test(text);
}

function isNotBlank(text: string): boolean {
  return text.trim() !== '';
}

function numeric(
  { isText, accepts }: NumericForm,
  range: NumericRange,
): FieldParser<number, number, false> {
  const { min = -Infinity, max = Infinity } = range;
  return field<number>(
    optional((value, path, issues) => {
      const parsed =
        typeof value === 'string' && isText(value) ? Number(value) : value;
      if (
        typeof parsed === 'number' &&
        accepts(parsed) &&
        parsed >= min &&
        parsed <= max
      ) {
        return parsed;
      }
      fail(issues, path, `Expected ${describeRange(range)}.`);
      return;
    }),
  );
}

function describeRange({ kind, min, max }: NumericRange): string {
  if (min !== undefined && max !== undefined) {
    return `${kind} from ${min} to ${max}`;
  }
  if (min !== undefined) {
    return `${kind} of ${min} or more`;
  }
  return max === undefined ? kind : `${kind} of ${max} or less`;
}
