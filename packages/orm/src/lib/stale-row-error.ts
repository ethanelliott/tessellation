import { HTTP_PROBLEM, type HttpProblem } from './http-problem.js';

/** `updateUnchanged()` found that the row was changed or deleted since it was read. HTTP answers it with a 409. */
export class StaleRowError extends Error {
  override readonly name = 'StaleRowError';
  readonly [HTTP_PROBLEM]: HttpProblem = {
    status: 409,
    code: 'stale_row',
    detail: 'This was changed since you read it. Load it again and try again.',
  };

  constructor(
    /** The table's name in the database. */
    readonly table: string,
  ) {
    super(`The ${table} row was changed or deleted since it was read.`);
  }
}
