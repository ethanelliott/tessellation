import type { MigrationContext } from '@tessellation/orm';
import type oracledb from 'oracledb';

import { bindOf } from './binds.js';
import { type AnyRow, fetchTypeOf, resultOf } from './results.js';
import { statementsIn } from './sql-script.js';
import { sql } from './sql.js';
import { commitsAnyway } from './transaction.js';

class PartlyApplied extends Error {
  constructor(statement: string, committed: number, cause: unknown) {
    super(
      `${JSON.stringify(shortened(statement))} failed. Oracle commits at every statement that changes the schema, so the ${committed === 1 ? 'one' : committed} before it stayed: undo ${committed === 1 ? 'it' : 'them'} before applying the migration again.`,
      { cause },
    );
  }
}

export function migrationContext(
  connection: oracledb.Connection,
): MigrationContext {
  let committed = 0;
  const run = async (
    text: string,
    values: readonly unknown[],
  ): Promise<oracledb.Result<unknown>> => {
    try {
      const result = await connection.execute(text, values.map(bindOf), {
        fetchTypeHandler: fetchTypeOf,
      });
      committed += commitsAnyway(text) ? 1 : 0;
      return result;
    } catch (error) {
      throw committed > 0 ? new PartlyApplied(text, committed, error) : error;
    }
  };
  return {
    query: async (query): Promise<AnyRow[]> => {
      if (typeof query !== 'string') {
        return (await resultOf(query, await run(query.text, query.values)))
          .rows;
      }
      let rows: AnyRow[] = [];
      for (const statement of statementsIn(query)) {
        ({ rows } = await resultOf(
          sql.unsafe(statement),
          await run(statement, []),
        ));
      }
      return rows;
    },
  };
}

function shortened(statement: string): string {
  const line = statement.replaceAll(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}
