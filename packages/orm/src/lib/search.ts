import type { Columns } from './table.js';

/** The text that `search()` and `matches` look in. */
export interface SearchOptions<K extends string> {
  /** Text columns, the most telling first: a match in an earlier one ranks higher. Up to four. */
  readonly columns: readonly K[];
  /**
   * PostgreSQL's text search configuration, which decides which words are
   * forms of the same one. `simple` takes each word as it is. Defaults to
   * `english`.
   */
  readonly language?: string;
}

/** What a table's searches look in, with column keys. */
export interface SearchSpec {
  readonly columns: readonly string[];
  readonly language: string;
}

const MOST_COLUMNS = 4;

export function searchSpec(
  table: string,
  columns: Columns,
  options: SearchOptions<string> | undefined,
): SearchSpec | undefined {
  if (options === undefined) {
    return undefined;
  }
  const { columns: keys, language = 'english' } = options;
  if (keys.length === 0 || keys.length > MOST_COLUMNS) {
    throw new TypeError(
      `Table ${table} needs one to ${MOST_COLUMNS} columns to search, not ${keys.length}.`,
    );
  }
  const other = keys.find((key) => columns[key].config.kind !== 'text');
  if (other !== undefined) {
    throw new TypeError(`Table ${table} can only search text, not ${other}.`);
  }
  const hidden = keys.find(
    (key) => columns[key].config.encryptedFor !== undefined,
  );
  if (hidden !== undefined) {
    throw new TypeError(
      `Table ${table} can't search ${hidden}, which is encrypted.`,
    );
  }
  if (!/^[a-z_]+$/.test(language)) {
    throw new TypeError(`${language} is not a text search configuration.`);
  }
  return { columns: keys, language };
}
