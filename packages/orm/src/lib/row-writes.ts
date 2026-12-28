import type { SqlFragment } from './dialect.js';
import type { Values } from './find-options.js';
import type { PlannedRow } from './insert-batches.js';
import { checkNamesRows } from './names-rows.js';
import { DATABASE_TIME, RowValues } from './row-values.js';
import type { Statements } from './statements.js';
import { columnOf, metaOf, tableName } from './table.js';
import { ne } from './where.js';

interface ConflictOptions {
  readonly conflict: readonly string[];
  readonly update?: readonly string[] | undefined;
}

export class RowWrites<Q extends SqlFragment> {
  private readonly values: RowValues;

  constructor(private readonly statements: Statements<Q>) {
    this.values = new RowValues(statements.table);
  }

  insert(values: readonly Values[]): PlannedRow[] {
    return values.map((value) => ({ values: this.values.insert(value) }));
  }

  upserts(
    values: readonly Values[],
    { conflict, update }: ConflictOptions,
  ): PlannedRow[] {
    return values.map((value) => {
      const row = this.values.insert(value);
      return {
        values: row,
        key: this.conflictKey(row, conflict),
        update:
          update === undefined
            ? this.values
                .changes(value)
                .map(([key]) => key)
                .filter((key) => !conflict.includes(key))
            : update.filter((key) => !this.values.isVersion(key)),
      };
    });
  }

  upsert(
    rows: readonly PlannedRow['values'][],
    update: readonly string[],
    conflict: readonly string[],
  ): Q {
    const { deletedAt } = metaOf(this.statements.table);
    const restored: [string, unknown][] =
      deletedAt === undefined || update.includes(deletedAt)
        ? []
        : [[deletedAt, null]];
    const changes = update.length > 0;
    return this.statements.upsert(rows, {
      conflict,
      update,
      set: [
        ...restored,
        ...(changes
          ? this.values.onUpdate(new Set([...update, ...conflict]))
          : []),
      ],
      increments: changes ? this.values.nextVersion() : [],
    });
  }

  update(where: Values, values: Values): Q {
    const set = this.values.changes(values);
    if (set.length === 0) {
      throw new TypeError('update() needs at least one column to set.');
    }
    return this.statements.returning(
      this.statements.update({
        where: this.guarded(where, 'update'),
        ...this.withUpkeep(set),
      }),
    );
  }

  increment(where: Values, amounts: Values): Q {
    const increments = this.values
      .changes(amounts)
      .map(([key, amount]) => this.checkedAmount(key, amount));
    if (increments.length === 0) {
      throw new TypeError('increment() needs at least one column to add to.');
    }
    return this.statements.returning(
      this.statements.update({
        where: this.guarded(where, 'increment'),
        set: this.values.onUpdate(new Set(increments.map(([key]) => key))),
        increments: [...increments, ...this.values.nextVersion()],
      }),
    );
  }

  delete(where: Values): Q {
    const { deletedAt } = metaOf(this.statements.table);
    const guarded = this.guarded(where, 'delete');
    return deletedAt === undefined
      ? this.statements.delete(guarded)
      : this.statements.update({
          where: guarded,
          withDeleted: false,
          ...this.withUpkeep([[deletedAt, DATABASE_TIME]]),
        });
  }

  restore(where: Values): Q {
    const { table } = this.statements;
    const { deletedAt } = metaOf(table);
    if (deletedAt === undefined) {
      throw new TypeError(
        `${tableName(table)} has no deletedAt() column, so its deleted rows are gone.`,
      );
    }
    return this.statements.returning(
      this.statements.update({
        where: {
          and: [this.guarded(where, 'restore'), { [deletedAt]: ne(null) }],
        },
        withDeleted: true,
        ...this.withUpkeep([[deletedAt, null]]),
      }),
    );
  }

  purge(where: Values): Q {
    return this.statements.delete(this.guarded(where, 'purge'));
  }

  unchanged(row: Values): Values {
    const { table } = this.statements;
    const { primaryKey, version } = metaOf(table);
    if (version === undefined || primaryKey.length === 0) {
      throw new TypeError(
        `updateUnchanged() needs ${tableName(table)} to have a primary key and a version() column.`,
      );
    }
    return Object.fromEntries(
      [...primaryKey, version].map((key) => {
        if (row[key] === undefined) {
          throw new TypeError(`updateUnchanged() needs the row's ${key}.`);
        }
        return [key, row[key]];
      }),
    );
  }

  private withUpkeep(set: [string, unknown][]): {
    set: [string, unknown][];
    increments: [string, unknown][];
  } {
    return {
      set: [...set, ...this.values.onUpdate(new Set(set.map(([key]) => key)))],
      increments: this.values.nextVersion(),
    };
  }

  private checkedAmount(key: string, amount: unknown): [string, unknown] {
    const { kind } = columnOf(this.statements.table, key).config;
    if (
      kind !== 'decimal' &&
      typeof amount !== 'bigint' &&
      (typeof amount !== 'number' || !Number.isFinite(amount))
    ) {
      throw new TypeError(`increment() needs a number for ${key}.`);
    }
    return [key, amount];
  }

  private conflictKey(
    row: PlannedRow['values'],
    conflict: readonly string[],
  ): string | undefined {
    const { table, dialect } = this.statements;
    const values = new Map(row);
    return conflict.every((key) => isKnown(values.get(key)))
      ? JSON.stringify(
          conflict.map((key) =>
            dialect.toDriver(columnOf(table, key).config, values.get(key)),
          ),
          (_, value: unknown) =>
            typeof value === 'bigint' ? value.toString() : value,
        )
      : undefined;
  }

  private guarded(where: Values, action: string): Values {
    checkNamesRows(where, this.statements.table, {
      action,
      otherwise: `to ${action} every row, write the query with sql`,
    });
    return where;
  }
}

function isKnown(value: unknown): boolean {
  return value !== undefined && value !== DATABASE_TIME;
}
