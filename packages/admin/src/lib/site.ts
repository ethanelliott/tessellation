import { notFound } from '@tessellation/http';
import type { AnyTable, Repository, SqlQuery } from '@tessellation/orm';
import { tableName } from '@tessellation/orm/dialect';

import type { AdminTable } from './admin-table.js';
import { unlessRejected } from './rejected-value.js';
import { type AdminRow, TableView } from './table-view.js';

/** The `Database` of a database package. */
export interface AdminDatabase {
  from: <T extends AnyTable>(table: T) => Repository<T, SqlQuery>;
  transaction: <R>(fn: () => Promise<R>) => Promise<R>;
}

const MOST_CHOICES = 200;

export interface Choice {
  readonly value: unknown;
  readonly title: string;
}

export interface Referred {
  readonly relation: string;
  readonly target: TableView;
  readonly to: string;
}

export interface Related {
  readonly view: TableView;
  readonly key: string;
  readonly from: string;
}

export class Site {
  readonly views: readonly TableView[];

  constructor(
    readonly name: string | undefined,
    tables: readonly AdminTable[],
    private readonly database: () => AdminDatabase,
  ) {
    this.views = tables.map((table) => new TableView(table));
    const names = new Set(this.views.map(({ name: table }) => table));
    if (names.size < tables.length || tables.length === 0) {
      throw new Error('The admin site needs one or more tables, each once.');
    }
  }

  view(name: string): TableView {
    const view = this.find(name);
    if (view === undefined) {
      throw notFound('There is no such table.');
    }
    return view;
  }

  find(name: string): TableView | undefined {
    return this.views.find((view) => view.name === name);
  }

  rows(view: TableView): Repository<AnyTable, SqlQuery> {
    return this.database().from(view.table).withDeleted();
  }

  transaction<R>(work: () => Promise<R>): Promise<R> {
    return this.database().transaction(work);
  }

  async row(view: TableView, segment: string): Promise<AdminRow> {
    const where = view.whereKey(segment);
    const row =
      where === undefined ? undefined : await this.findRow(view, where);
    if (row === undefined) {
      throw notFound(`There is no such row in ${view.label}.`);
    }
    return row;
  }

  private findRow(
    view: TableView,
    where: AdminRow,
  ): Promise<AdminRow | undefined> {
    return unlessRejected<AdminRow | undefined>(
      this.rows(view).findOne({ where }),
      () => undefined,
    );
  }

  referenceOf(view: TableView, key: string): Referred | undefined {
    const reference = view.references.get(key);
    if (reference === undefined) {
      return undefined;
    }
    const target = this.find(reference.target);
    return target === undefined ? undefined : { ...reference, target };
  }

  relatedTo(view: TableView): Related[] {
    return Object.values(view.meta.relations).flatMap((relation) => {
      if (relation.kind !== 'many' || relation.link !== undefined) {
        return [];
      }
      const target = this.find(tableName(relation.target));
      return target?.fieldOf(relation.to) === undefined
        ? []
        : [{ view: target, key: relation.to, from: relation.from }];
    });
  }

  async choices({ target: view, to }: Referred): Promise<Choice[] | undefined> {
    const { deletedAt } = view.meta;
    const rows: AdminRow[] = await this.rows(view).find({
      select: view.lightKeys,
      where: deletedAt === undefined ? {} : { [deletedAt]: null },
      limit: MOST_CHOICES + 1,
    });
    return rows.length > MOST_CHOICES
      ? undefined
      : rows
          .map((row) => ({ value: row[to], title: view.titleOf(row) }))
          .toSorted((a, b) => a.title.localeCompare(b.title));
  }
}
