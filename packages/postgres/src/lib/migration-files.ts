import type { MigrationContext } from '@tessellation/orm';
import type pg from 'pg';

export function migrationContext(client: pg.ClientBase): MigrationContext {
  return {
    query: async (query) => {
      const result: unknown =
        typeof query === 'string'
          ? await client.query(query)
          : await client.query({ text: query.text, values: [...query.values] });
      return rowsOf(Array.isArray(result) ? result.at(-1) : result);
    },
  };
}

function rowsOf(result: unknown): Record<string, unknown>[] {
  if (typeof result !== 'object' || result === null || !('rows' in result)) {
    return [];
  }
  const { rows } = result;
  return Array.isArray(rows) ? rows.filter(isRecord) : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
