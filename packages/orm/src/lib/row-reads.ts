import type { Executor, QueryDialect, SqlFragment } from './dialect.js';
import type { ReadOptions, Values } from './find-options.js';
import { loadRelations } from './load-relations.js';
import { rowReader, wholeRowReader } from './row-reader.js';
import { checkDistinct, type Statements } from './statements.js';
import { type AnyTable, metaOf } from './table.js';

interface ReadFrom<Q extends SqlFragment> {
  readonly table: AnyTable;
  readonly dialect: QueryDialect<Q>;
  readonly executor: Executor<Q>;
  readonly statements: Statements<Q>;
  readonly related: (table: AnyTable) => RowReads<Q>;
}

export class RowReads<Q extends SqlFragment> {
  constructor(private readonly of: ReadFrom<Q>) {}

  async load(options: ReadOptions): Promise<Record<string, unknown>[]> {
    return this.trimmed((await this.read(options)).rows, options);
  }

  async read(
    options: ReadOptions,
    precise: readonly string[] = [],
  ): Promise<{ rows: Record<string, unknown>[]; raw: readonly Values[] }> {
    if (
      options.forUpdate !== undefined &&
      this.of.executor.inTransaction === false
    ) {
      throw new Error(
        'forUpdate locks rows until the transaction ends, so it needs a transaction().',
      );
    }
    const keys = this.keysOf(options, precise);
    const { rows: raw } = await this.of.executor.query(
      this.of.statements.select({ ...options, columns: keys, precise }),
    );
    return { rows: await this.loaded(raw, options, keys), raw };
  }

  keysOf(
    options: ReadOptions,
    precise: readonly string[] = [],
  ): string[] | undefined {
    checkDistinct(options);
    return options.select === undefined
      ? undefined
      : [
          ...new Set([
            ...options.select,
            ...precise,
            ...this.relationKeys(options.with),
          ]),
        ];
  }

  async loaded(
    raw: readonly Values[],
    options: ReadOptions,
    keys: readonly string[] | undefined,
  ): Promise<Record<string, unknown>[]> {
    const rows = raw.map(
      keys === undefined
        ? wholeRowReader(this.of.table, this.of.dialect)
        : rowReader(this.of.table, this.of.dialect, keys),
    );
    if (options.with !== undefined) {
      await loadRelations(
        {
          table: this.of.table,
          concurrent: this.of.executor.inTransaction === false,
          related: this.of.related,
        },
        rows,
        options.with,
      );
    }
    return rows;
  }

  trimmed(
    rows: Record<string, unknown>[],
    options: ReadOptions,
  ): Record<string, unknown>[] {
    if (options.select === undefined) {
      return rows;
    }
    const kept = new Set<string>([
      ...options.select,
      ...Object.keys(options.with ?? {}),
    ]);
    return rows.map((row) =>
      Object.fromEntries(Object.entries(row).filter(([key]) => kept.has(key))),
    );
  }

  private relationKeys(wanted: object | undefined): string[] {
    const { relations } = metaOf(this.of.table);
    return Object.keys(wanted ?? {})
      .filter((name) => Object.hasOwn(relations, name))
      .map((name) => relations[name].from);
  }
}
