/** How `stream()` reads rows. */
export interface StreamOptions {
  /** Rows to read from the database at a time. Defaults to 1000. */
  batch?: number;
}

export const DEFAULT_BATCH = 1000;

export function batchSize(size: number): number {
  if (!Number.isSafeInteger(size) || size < 1) {
    throw new TypeError(
      `batch must be a whole number of 1 or more, not ${size}.`,
    );
  }
  return size;
}
