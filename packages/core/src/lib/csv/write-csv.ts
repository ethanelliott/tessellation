import { checkSeparator } from './read-csv.js';

type Named<T> = keyof T & string;

export interface WriteCsvOptions<T> {
  /**
   * The columns, in order: names of properties, or an object of properties
   * and the titles to give them. Defaults to the properties of the first row.
   */
  columns?: readonly Named<T>[] | Readonly<Partial<Record<Named<T>, string>>>;
  /** What separates cells. Defaults to a comma. */
  separator?: string;
  /**
   * For files people open in a spreadsheet: marks the text as UTF-8, which
   * Excel needs, and puts a `'` before text that starts like a formula, so
   * that what users typed is not run.
   */
  spreadsheet?: boolean;
}

const CHUNK = 16_384;

/**
 * Writes objects as CSV, as text to stream, with a first row of column names.
 * Dates are written in ISO 8601, nested values as JSON, and null as nothing.
 *
 * ```ts
 * const rows = db.from(orders).stream();
 * await pipeline(
 *   writeCsv(rows, { columns: { id: 'Order', total: 'Total' } }),
 *   createWriteStream('orders.csv'),
 * );
 * ```
 */
export async function* writeCsv<T extends object>(
  rows: Iterable<T> | AsyncIterable<T>,
  options: WriteCsvOptions<T> = {},
): AsyncGenerator<string, void> {
  const { separator = ',', spreadsheet = false } = options;
  checkSeparator(separator, 'writeCsv()');
  const lineOf = (values: readonly unknown[]): string =>
    `${values.map((value) => cellOf(value, separator, spreadsheet)).join(separator)}\r\n`;
  let columns = titlesOf(options.columns);
  let text = spreadsheet ? '\uFEFF' : '';
  if (columns !== undefined) {
    text += lineOf(columns.map(([, title]) => title));
  }
  for await (const row of rows) {
    if (columns === undefined) {
      columns = Object.keys(row).map((name) => [name, name]);
      text += lineOf(columns.map(([, title]) => title));
    }
    text += lineOf(columns.map(([name]) => Reflect.get(row, name)));
    if (text.length >= CHUNK) {
      yield text;
      text = '';
    }
  }
  if (text !== '') {
    yield text;
  }
}

function titlesOf(
  columns: object | undefined,
): (readonly [name: string, title: string])[] | undefined {
  if (columns === undefined) {
    return undefined;
  }
  return Array.isArray(columns)
    ? columns.map((name: string) => [name, name])
    : Object.entries(columns).map(([name, title]) => [name, String(title)]);
}

function cellOf(
  value: unknown,
  separator: string,
  spreadsheet: boolean,
): string {
  const text = textOf(value);
  const safe =
    spreadsheet && typeof value === 'string' && /^[=+\-@\t\r]/.test(text)
      ? `'${text}`
      : text;
  return safe.includes(separator) || /["\r\n]|^\s|\s$/.test(safe)
    ? `"${safe.replaceAll('"', '""')}"`
    : safe;
}

function textOf(value: unknown): string {
  switch (typeof value) {
    case 'string':
      return value;
    case 'number':
    case 'bigint':
    case 'boolean':
      return String(value);
    default:
      return value === null || value === undefined ? '' : nestedText(value);
  }
}

function nestedText(value: unknown): string {
  return value instanceof Date ? value.toISOString() : JSON.stringify(value);
}
