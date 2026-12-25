/** A row of a CSV file that could not be read. */
export class CsvError extends Error {
  override readonly name = 'CsvError';

  constructor(
    /** The line the row starts on, counted from 1. */
    readonly line: number,
    /** What is wrong with it. */
    readonly problem: string,
  ) {
    super(`Line ${line}: ${problem}`);
  }
}
