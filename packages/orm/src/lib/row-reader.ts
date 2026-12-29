import type { ColumnConfig } from './columns.js';
import type { QueryDialect } from './dialect.js';
import { type AnyTable, columnName, columnOf, metaOf } from './table.js';

type Values = Readonly<Record<string, unknown>>;
type Decode = (value: unknown) => unknown;

export type RowReader = (raw: Values) => Record<string, unknown>;

type Converter = Pick<QueryDialect, 'fromDriver' | 'decoder'>;

interface Field {
  readonly key: string;
  readonly name: string;
  readonly decode: Decode | undefined;
}

const whole = new WeakMap<object, WeakMap<AnyTable, RowReader>>();

export function readerOf(
  table: AnyTable,
  dialect: Converter,
  keys: readonly string[] | undefined,
): RowReader {
  return keys === undefined
    ? wholeRowReader(table, dialect)
    : rowReader(table, dialect, keys);
}

function wholeRowReader(table: AnyTable, dialect: Converter): RowReader {
  let readers = whole.get(dialect);
  if (readers === undefined) {
    readers = new WeakMap();
    whole.set(dialect, readers);
  }
  let reader = readers.get(table);
  if (reader === undefined) {
    reader = rowReader(table, dialect, metaOf(table).keys);
    readers.set(table, reader);
  }
  return reader;
}

function rowReader(
  table: AnyTable,
  dialect: Converter,
  keys: readonly string[],
): RowReader {
  const fields = keys.map((key): Field => {
    const column = columnOf(table, key);
    return {
      key,
      name: columnName(column),
      decode: decoderOf(dialect, column.config),
    };
  });
  return (raw) => {
    const row: Record<string, unknown> = {};
    for (const { key, name, decode } of fields) {
      const value = raw[name] ?? null;
      row[key] = value === null || decode === undefined ? value : decode(value);
    }
    return row;
  };
}

function decoderOf(
  dialect: Converter,
  column: ColumnConfig,
): Decode | undefined {
  return dialect.decoder === undefined
    ? (value) => dialect.fromDriver(column, value)
    : dialect.decoder(column);
}
