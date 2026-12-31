import { uninterruptible } from '@tessellation/core';
import type { SqlQuery } from '@tessellation/orm';
import type { BatchOptions } from '@tessellation/orm/dialect';

import { sql } from './sql.js';

export interface CursorConnection {
  readonly cursor: SqlQuery;
  readonly inside: <T>(fn: () => Promise<T>) => Promise<T>;
  readonly query: (
    query: SqlQuery,
  ) => Promise<{ readonly rows: Record<string, unknown>[] }>;
  readonly usable: () => boolean;
}

export async function* cursorBatches<R>(
  { cursor, inside, query, usable }: CursorConnection,
  source: SqlQuery,
  { size, read }: BatchOptions<R>,
): AsyncGenerator<R[], void, undefined> {
  await inside(() =>
    query(sql`declare ${cursor} no scroll cursor for ${source}`),
  );
  try {
    let full = true;
    while (full) {
      const { count, batch } = await inside(async () => {
        const { rows } = await query(
          sql`fetch ${sql.unsafe(String(size))} from ${cursor}`,
        );
        return { count: rows.length, batch: await read(rows) };
      });
      full = count === size;
      yield batch;
    }
  } finally {
    if (usable()) {
      await uninterruptible(() => inside(() => query(sql`close ${cursor}`)));
    }
  }
}
