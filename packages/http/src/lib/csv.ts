import { writeCsv, type WriteCsvOptions } from '@tessellation/core';

import { attachment } from './files/file.js';
import type { Reply } from './reply.js';
import { stream, type StreamBody } from './streaming.js';

export interface CsvOptions<T> extends WriteCsvOptions<T> {
  /** The name to save the file under. Without it browsers may show the text. */
  filename?: string;
  headers?: Record<string, string>;
}

/**
 * A response of rows as CSV, streamed as they come.
 *
 * ```ts
 * r.get('/orders.csv', {
 *   handler: () =>
 *     csv(inject(Database).from(orders).stream(), {
 *       filename: 'orders.csv',
 *       columns: { id: 'Order', total: 'Total' },
 *       spreadsheet: true,
 *     }),
 * });
 * ```
 */
export function csv<T extends object>(
  rows: Iterable<T> | AsyncIterable<T>,
  { filename, headers, ...options }: CsvOptions<T> = {},
): Reply<StreamBody> {
  return stream(writeCsv(rows, options), {
    contentType: 'text/csv; charset=utf-8',
    headers: {
      ...headers,
      ...(filename === undefined
        ? {}
        : { 'content-disposition': attachment(filename) }),
    },
  });
}
