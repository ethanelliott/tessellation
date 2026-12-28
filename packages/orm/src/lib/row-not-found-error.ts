import { HTTP_PROBLEM, type HttpProblem } from './http-problem.js';

/** `get()`, `updateOne()` or `deleteOne()` found no row. HTTP answers it with a 404. */
export class RowNotFoundError extends Error {
  override readonly name = 'RowNotFoundError';
  readonly [HTTP_PROBLEM]: HttpProblem;

  constructor(
    /** The table's name in the database. */
    readonly table: string,
    /** What to say to the client, such as `No such invitation.` */
    detail?: string,
  ) {
    super(detail ?? `No ${table} row matches.`);
    this[HTTP_PROBLEM] = {
      status: 404,
      ...(detail === undefined ? {} : { detail }),
    };
  }
}
