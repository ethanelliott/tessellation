/** `updateUnchanged()` found that the row was changed or deleted since it was read. */
export class StaleRowError extends Error {
  override readonly name = 'StaleRowError';

  constructor(
    /** The table's name in the database. */
    readonly table: string,
  ) {
    super(`The ${table} row was changed or deleted since it was read.`);
  }
}
