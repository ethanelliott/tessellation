/**
 * The only row, or undefined when there is none. Throws when there are more,
 * since a query expected to find one row that finds several is a bug.
 */
export function atMostOne<Row>(rows: readonly Row[]): Row | undefined {
  if (rows.length > 1) {
    throw new Error(
      `Expected at most one row, got ${rows.length}. Use first() to take the first of several rows.`,
    );
  }
  return rows[0];
}
