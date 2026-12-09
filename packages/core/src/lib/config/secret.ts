import { field, type FieldParser } from './settings-schema.js';

const HIDDEN = '[Redacted]';

/**
 * A sensitive value, such as a password, that prints as `[Redacted]`: in
 * logs, JSON, string templates and `console.log()`. Call `reveal()` where the
 * value itself is needed.
 */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  /** The value itself. */
  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return HIDDEN;
  }

  toJSON(): string {
    return HIDDEN;
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `Secret ${HIDDEN}`;
  }
}

/**
 * A string setting that parses to a `Secret`, so it never shows in logs or
 * dumps of the config. Takes a `pattern` the text must match, as
 * `settings.string()` does; the error does not repeat the value.
 *
 * ```ts
 * password: settings.secret(),
 * ```
 */
export function secret(
  pattern?: RegExp,
  description = 'a string',
): FieldParser<Secret, string, false> {
  return field<Secret, string>((value, path, issues) => {
    if (value === undefined || value instanceof Secret) {
      return value;
    }
    if (
      typeof value === 'string' &&
      (pattern === undefined || pattern.test(value))
    ) {
      return new Secret(value);
    }
    issues.push({ message: `Expected ${description}.`, path });
    return undefined;
  });
}
