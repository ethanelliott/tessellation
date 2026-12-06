const FRAGMENT = Symbol('sql');

/** A parameterized query: text with `$1`, `$2`, ... and the values for them. */
export interface SqlQuery {
  readonly text: string;
  readonly values: readonly unknown[];
  readonly [FRAGMENT]: true;
}

interface Part {
  readonly strings: readonly string[];
  readonly values: readonly unknown[];
}

class Fragment implements SqlQuery {
  readonly [FRAGMENT] = true as const;
  private compiled: { text: string; values: unknown[] } | undefined;

  constructor(readonly part: Part) {}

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
        text += `$${values.length}`;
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
 * Builds a parameterized query. Values become parameters; `sql` fragments
 * are embedded.
 *
 * ```ts
 * sql`select * from projects where ${sql`owner = ${ownerId}`} limit ${limit}`;
 * ```
 */
export function sql(
  strings: TemplateStringsArray,
  ...values: unknown[]
): SqlQuery {
  return new Fragment({ strings: [...strings], values });
}

/** A quoted identifier from trusted code. Never pass user input. */
sql.identifier = (name: string): SqlQuery =>
  new Fragment({ strings: [`"${name.replaceAll('"', '""')}"`], values: [] });

/** Joins fragments with a separator, a comma by default. */
sql.join = (
  fragments: readonly SqlQuery[],
  separator: SqlQuery = sql`, `,
): SqlQuery => {
  const strings: string[] = [''];
  const values: unknown[] = [];
  fragments.forEach((fragment, index) => {
    if (index > 0) {
      values.push(separator);
      strings.push('');
    }
    values.push(fragment);
    strings.push('');
  });
  return new Fragment({ strings, values });
};

/** Raw SQL text from trusted code. Never pass user input. */
sql.unsafe = (text: string): SqlQuery =>
  new Fragment({ strings: [text], values: [] });

export function isSqlQuery(value: unknown): value is SqlQuery {
  return value instanceof Fragment;
}
