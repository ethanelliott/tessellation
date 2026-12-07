import type { SqlTag } from './dialect.js';

const FRAGMENT = Symbol('sql');

/** A parameterized query: text with the database's placeholders and the values for them. */
export interface SqlQuery {
  readonly text: string;
  readonly values: readonly unknown[];
  readonly [FRAGMENT]: true;
}

interface Part {
  readonly strings: readonly string[];
  readonly values: readonly unknown[];
}

type Placeholder = (position: number) => string;

class Fragment implements SqlQuery {
  readonly [FRAGMENT] = true as const;
  private compiled: { text: string; values: unknown[] } | undefined;

  constructor(
    readonly part: Part,
    private readonly placeholder: Placeholder,
  ) {}

  get text(): string {
    return this.compile().text;
  }

  get values(): readonly unknown[] {
    return this.compile().values;
  }

  render(values: unknown[]): string {
    const { strings, values: own } = this.part;
    let text = strings[0] ?? '';
    own.forEach((value, index) => {
      if (value instanceof Fragment) {
        text += value.render(values);
      } else {
        values.push(value);
        text += this.placeholder(values.length);
      }
      text += strings[index + 1] ?? '';
    });
    return text;
  }

  private compile(): { text: string; values: unknown[] } {
    if (this.compiled === undefined) {
      const values: unknown[] = [];
      this.compiled = { text: this.render(values), values };
    }
    return this.compiled;
  }
}

/**
 * A `sql` template tag that writes parameters with `placeholder`, such as
 * `$1` or `?`. Fragments from any tag nest in each other.
 *
 * ```ts
 * export const sql = createSqlTag((position) => `$${position}`);
 * ```
 */
export function createSqlTag(placeholder: Placeholder): SqlTag<SqlQuery> {
  const fragment = (part: Part): SqlQuery => new Fragment(part, placeholder);
  const sql = (strings: TemplateStringsArray, ...values: unknown[]): SqlQuery =>
    fragment({ strings: [...strings], values });
  return Object.assign(sql, {
    identifier: (name: string): SqlQuery =>
      fragment({ strings: [`"${name.replaceAll('"', '""')}"`], values: [] }),
    join: (
      fragments: readonly SqlQuery[],
      separator: SqlQuery = sql`, `,
    ): SqlQuery => {
      const strings: string[] = [''];
      const values: unknown[] = [];
      fragments.forEach((item, index) => {
        if (index > 0) {
          values.push(separator);
          strings.push('');
        }
        values.push(item);
        strings.push('');
      });
      return fragment({ strings, values });
    },
    unsafe: (text: string): SqlQuery =>
      fragment({ strings: [text], values: [] }),
  });
}

/** Whether `value` was built by a `sql` tag. */
export function isSqlQuery(value: unknown): value is SqlQuery {
  return value instanceof Fragment;
}
