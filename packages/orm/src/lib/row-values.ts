import { type AnyTable, columnOf, metaOf, tableName } from './table.js';

type Entries = [string, unknown][];

export class RowValues {
  constructor(private readonly table: AnyTable) {}

  private given(values: Readonly<Record<string, unknown>>): Entries {
    const entries: Entries = [];
    for (const [key, value] of Object.entries(values)) {
      const { generated } = columnOf(this.table, key).config;
      if (value !== undefined && generated !== undefined) {
        throw new TypeError(
          `The database computes ${tableName(this.table)}.${key}, so it cannot be written.`,
        );
      }
      if (value !== undefined) {
        entries.push([key, value]);
      }
    }
    return entries;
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
    const entries = this.given(values);
    const given = new Set(entries.map(([key]) => key));
    return [...entries, ...this.generated('defaultFn', given)];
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
        entries.push([key, generate()]);
      }
    }
    return entries;
  }
}
