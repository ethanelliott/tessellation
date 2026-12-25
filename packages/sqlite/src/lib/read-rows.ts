import type { SQLInputValue, StatementSync } from 'node:sqlite';

type RawRow = Record<string, unknown>;

const LARGEST = BigInt(Number.MAX_SAFE_INTEGER);

const withLargeIntegers = new WeakSet<StatementSync>();
const withRows = new WeakMap<StatementSync, boolean>();

export function returnsRows(statement: StatementSync): boolean {
  const known = withRows.get(statement);
  if (known !== undefined) {
    return known;
  }
  const returns = statement.columns().length > 0;
  withRows.set(statement, returns);
  return returns;
}

export function readRows(
  statement: StatementSync,
  parameters: readonly SQLInputValue[],
  { writes }: { readonly writes: boolean },
): RawRow[] {
  if (writes || withLargeIntegers.has(statement)) {
    return readLarge(statement, parameters);
  }
  try {
    return statement.all(...parameters);
  } catch (error) {
    if (!isTooLarge(error)) {
      throw error;
    }
    withLargeIntegers.add(statement);
    return readLarge(statement, parameters);
  }
}

export function* iterateRows(
  statement: StatementSync,
  parameters: readonly SQLInputValue[],
): Generator<RawRow, void, undefined> {
  statement.setReadBigInts(true);
  for (const row of statement.iterate(...parameters)) {
    yield smallestNumbers(row);
  }
}

function readLarge(
  statement: StatementSync,
  parameters: readonly SQLInputValue[],
): RawRow[] {
  statement.setReadBigInts(true);
  const rows: RawRow[] = statement.all(...parameters);
  rows.forEach(smallestNumbers);
  return rows;
}

function smallestNumbers(row: RawRow): RawRow {
  for (const key of Object.keys(row)) {
    const value = row[key];
    if (typeof value === 'bigint' && value <= LARGEST && value >= -LARGEST) {
      row[key] = Number(value);
    }
  }
  return row;
}

function isTooLarge(error: unknown): boolean {
  return (
    error instanceof RangeError &&
    'code' in error &&
    error.code === 'ERR_OUT_OF_RANGE'
  );
}
