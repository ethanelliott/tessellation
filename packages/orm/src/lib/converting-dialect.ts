import type { ColumnConfig } from './columns.js';
import type { QueryDialect, SqlFragment, TextEncryption } from './dialect.js';

type Convert = (value: unknown) => unknown;

const converting = new WeakMap<object, unknown>();

export function convertingDialect<Q extends SqlFragment>(
  dialect: QueryDialect<Q>,
): QueryDialect<Q> {
  const existing = converting.get(dialect);
  if (existing !== undefined) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- stored below, under the dialect it was made from.
    return existing as QueryDialect<Q>;
  }
  const { encryption } = dialect;
  const decoder = (column: ColumnConfig): Convert | undefined => {
    const fromDriver = driverDecoder(dialect, column);
    const fromStored = storedDecoder(column, encryption);
    if (fromStored === undefined || fromDriver === undefined) {
      return fromStored ?? fromDriver;
    }
    return (value) => fromStored(fromDriver(value));
  };
  const result: QueryDialect<Q> = {
    ...dialect,
    toDriver: (column, value) =>
      dialect.toDriver(column, stored(column, value, encryption)),
    fromDriver: (column, value) => {
      const decode = value === null ? undefined : decoder(column);
      return decode === undefined ? value : decode(value);
    },
    decoder,
  };
  converting.set(dialect, result);
  converting.set(result, result);
  return result;
}

function driverDecoder(
  dialect: Pick<QueryDialect, 'decoder' | 'fromDriver'>,
  column: ColumnConfig,
): Convert | undefined {
  return dialect.decoder === undefined
    ? (value) => dialect.fromDriver(column, value)
    : dialect.decoder(column);
}

function stored(
  column: ColumnConfig,
  value: unknown,
  encryption: TextEncryption | undefined,
): unknown {
  if (value === null) {
    return null;
  }
  const { mapping, encryptedFor } = column;
  const mapped = mapping === undefined ? value : mapping.toDatabase(value);
  return encryptedFor === undefined
    ? mapped
    : required(encryption).encrypt(JSON.stringify(mapped), encryptedFor);
}

function storedDecoder(
  { mapping, encryptedFor }: ColumnConfig,
  encryption: TextEncryption | undefined,
): Convert | undefined {
  if (encryptedFor === undefined) {
    return mapping?.fromDatabase;
  }
  return (value) => {
    const decrypted: unknown = JSON.parse(
      required(encryption).decrypt(String(value), encryptedFor),
    );
    return mapping === undefined ? decrypted : mapping.fromDatabase(decrypted);
  };
}

function required(encryption: TextEncryption | undefined): TextEncryption {
  if (encryption === undefined) {
    throw new Error(
      'An encrypted() column needs provideEncryption() from @tessellation/core in the providers.',
    );
  }
  return encryption;
}
