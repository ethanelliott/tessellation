import type { DatabaseSync } from 'node:sqlite';

import type { MigrationContext } from '@tessellation/orm';

import { toParameter } from './parameters.js';

export function migrationContext(db: DatabaseSync): MigrationContext {
  return {
    query: async (query) => {
      if (typeof query === 'string') {
        db.exec(query);
        return Promise.resolve([]);
      }
      const statement = db.prepare(query.text);
      const parameters = query.values.map(toParameter);
      if (statement.columns().length === 0) {
        statement.run(...parameters);
        return Promise.resolve([]);
      }
      return Promise.resolve(statement.all(...parameters));
    },
  };
}
