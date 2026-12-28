import {
  type AnyTable,
  columnOf,
  metaOf,
  scopeOf,
  tableName,
} from './table.js';

type Entries = [string, unknown][];

export const DATABASE_TIME = Symbol('the time of the database');

export class RowValues {
  constructor(private readonly table: AnyTable) {}

  private given(values: Readonly<Record<string, unknown>>): Entries {
    const entries: Entries = [];
    const scope = scopeOf(this.table);
    for (const [key, value] of Object.entries(values)) {
      const { generated } = columnOf(this.table, key).config;
      if (value !== undefined && generated !== undefined) {
        throw new TypeError(
          `The database computes ${tableName(this.table)}.${key}, so it cannot be written.`,
        );
      }
      if (value !== undefined) {
        this.checkScope(key, value, scope[key]);
        entries.push([key, value]);
      }
    }
    return entries;
  }

  private checkScope(key: string, value: unknown, scope: unknown): void {
    if (scope !== undefined && scope !== value) {
      throw new TypeError(
        `${tableName(this.table)} can only be written with the current ${key} here, not another.`,
      );
    }
  }

  changes(values: Readonly<Record<string, unknown>>): Entries {
    return this.given(values).filter(([key]) => !this.isVersion(key));
  }

  isVersion(key: string): boolean {
    return key === metaOf(this.table).version;
  }

  nextVersion(): Entries {
    const { version } = metaOf(this.table);
    return version === undefined ? [] : [[version, 1]];
  }

  insert(values: Readonly<Record<string, unknown>>): Entries {
    const scope = Object.entries(scopeOf(this.table)).filter(
      ([key, value]) => value !== undefined && values[key] === undefined,
    );
    const entries = [...this.given(values), ...scope];
    const given = new Set(entries.map(([key]) => key));
    return [
      ...entries,
      ...this.generated('defaultFn', given),
      ...this.zonelessTimes(given),
    ];
  }

  private zonelessTimes(given: ReadonlySet<string>): Entries {
    return metaOf(this.table)
      .keys.filter((key) => {
        const { config } = columnOf(this.table, key);
        return (
          config.zoneless === true &&
          config.default?.kind === 'now' &&
          !given.has(key)
        );
      })
      .map((key) => [key, DATABASE_TIME]);
  }

  onUpdate(given: ReadonlySet<string>): Entries {
    return this.generated('onUpdate', given);
  }

  private generated(
    by: 'defaultFn' | 'onUpdate',
    given: ReadonlySet<string>,
  ): Entries {
    const entries: Entries = [];
    for (const key of metaOf(this.table).keys) {
      const generate = columnOf(this.table, key).config[by];
      if (generate !== undefined && !given.has(key)) {
        entries.push([key, generate === 'now' ? DATABASE_TIME : generate()]);
      }
    }
    return entries;
  }
}
