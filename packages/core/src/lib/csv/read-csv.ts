import { type Size, toBytes } from '../config/settings-schema.js';
import type {
  InferSchemaOutput,
  StandardSchemaIssue,
  StandardSchemaV1,
} from '../config/standard-schema.js';
import { CsvError } from './csv-error.js';
import { type CsvRow, CsvRows } from './csv-rows.js';

/** CSV text, or a file as it arrives, in UTF-8. */
export type CsvSource =
  string | AsyncIterable<string | Uint8Array> | Iterable<string>;

export interface ReadCsvOptions<S extends StandardSchemaV1 | undefined> {
  /** Checks and converts each row, an object of strings by column name. */
  schema?: S;
  /** The names of the columns, for a file without a first row that has them. */
  columns?: readonly string[];
  /** What separates cells. Defaults to a comma. */
  separator?: string;
  /** Gets the rows that are not as they should be, which are then left out. Without it the first one throws. */
  invalid?: (error: CsvError) => void;
  /** The largest row accepted, so that a quote nobody closed does not fill the memory. Defaults to `1mb`. */
  maxRowSize?: Size;
}

type CsvRecord<S extends StandardSchemaV1 | undefined> =
  S extends StandardSchemaV1 ? InferSchemaOutput<S> : Record<string, string>;

/**
 * Reads CSV one row at a time, as objects by the names in its first row. Give
 * a `schema` to check and convert them.
 *
 * ```ts
 * const Product = z.object({ sku: z.string().min(1), price: z.coerce.number() });
 *
 * for await (const product of readCsv(body, { schema: Product })) {
 *   await db.from(products).insert(product);
 * }
 * ```
 */
export async function* readCsv<
  S extends StandardSchemaV1 | undefined = undefined,
>(
  source: CsvSource,
  options: ReadCsvOptions<S> = {},
): AsyncGenerator<CsvRecord<S>, void> {
  const { invalid, schema } = options;
  let columns = options.columns;
  for await (const row of rowsOf(source, options)) {
    if (columns === undefined) {
      columns = headerOf(row);
      continue;
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the schema's output, or without one the strings.
      yield (await checked(row, columns, schema)) as CsvRecord<S>;
    } catch (error) {
      if (!(error instanceof CsvError) || invalid === undefined) {
        throw error;
      }
      invalid(error);
    }
  }
}

async function* rowsOf(
  source: CsvSource,
  options: ReadCsvOptions<StandardSchemaV1 | undefined>,
): AsyncGenerator<CsvRow> {
  const { separator = ',', maxRowSize = '1mb' } = options;
  checkSeparator(separator, 'readCsv()');
  const rows = new CsvRows({
    separator,
    maxRowSize: toBytes(maxRowSize, 'readCsv() maxRowSize'),
  });
  const decoder = new TextDecoder();
  for await (const chunk of typeof source === 'string' ? [source] : source) {
    yield* rows.add(
      typeof chunk === 'string'
        ? chunk
        : decoder.decode(chunk, { stream: true }),
    );
  }
  yield* rows.add(decoder.decode());
  yield* rows.end();
}

export function checkSeparator(separator: string, where: string): void {
  if (separator.length !== 1 || /["\r\n]/.test(separator)) {
    throw new TypeError(
      `${where} takes a separator of one character, not ${JSON.stringify(separator)}.`,
    );
  }
}

function headerOf({ line, cells }: CsvRow): string[] {
  const names = cells.map((cell) => cell.replace(/^\uFEFF/, '').trim());
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) {
      throw new CsvError(line, `Two columns are named "${name}".`);
    }
    seen.add(name);
  }
  return names;
}

async function checked(
  { line, cells }: CsvRow,
  columns: readonly string[],
  schema: StandardSchemaV1 | undefined,
): Promise<unknown> {
  if (cells.length !== columns.length) {
    throw new CsvError(
      line,
      `The row has ${cells.length} cells, not ${columns.length}.`,
    );
  }
  const record = Object.fromEntries(
    columns.map((name, index) => [name, cells[index]]),
  );
  if (schema === undefined) {
    return record;
  }
  const result = await schema['~standard'].validate(record);
  if (result.issues !== undefined) {
    throw new CsvError(line, result.issues.map(described).join('; '));
  }
  return result.value;
}

function described({ message, path = [] }: StandardSchemaIssue): string {
  const names = path.map((part) =>
    String(typeof part === 'object' ? part.key : part),
  );
  return names.length === 0 ? message : `${names.join('.')}: ${message}`;
}
