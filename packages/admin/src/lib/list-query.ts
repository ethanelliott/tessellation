import { badRequest, type RawQuery } from '@tessellation/http';
import { ilike, ne } from '@tessellation/orm';

import type { Field, TableView } from './table-view.js';
import { InvalidValue, isEditable, isSafeToFind, valueOf } from './values.js';

export interface ListQuery {
  readonly search: string;
  readonly sort: string;
  readonly page: number;
  readonly deleted: boolean;
  readonly filters: ReadonlyMap<string, string>;
}

const LAST_PAGE = 1_000_000;
const FILTER = 'is:';

export function readQuery(view: TableView, query: RawQuery): ListQuery {
  const filters = new Map<string, string>();
  for (const name of Object.keys(query)) {
    const value = textAt(query, name);
    const key = name.slice(FILTER.length);
    if (name.startsWith(FILTER) && value !== '') {
      if (!canFilter(view.fieldOf(key))) {
        throw badRequest(`${view.label} cannot be filtered by ${key}.`);
      }
      filters.set(key, value);
    }
  }
  const page = Number(textAt(query, 'page'));
  return {
    search: textAt(query, 'q').trim(),
    sort: textAt(query, 'sort'),
    page: Number.isInteger(page) ? Math.min(Math.max(page, 1), LAST_PAGE) : 1,
    deleted: textAt(query, 'deleted') !== '',
    filters,
  };
}

export function queryText(query: ListQuery): string {
  const { search, sort, page, deleted, filters } = query;
  const entries = [
    ['q', search],
    ['sort', sort],
    ['deleted', deleted ? '1' : ''],
    ...[...filters].map(([key, text]) => [`${FILTER}${key}`, text]),
    ['page', page === 1 ? '' : String(page)],
  ].filter(([, text]) => text !== '');
  return entries.length === 0 ? '' : `?${String(new URLSearchParams(entries))}`;
}

export const filterName = (key: string): string => `${FILTER}${key}`;

export function canSort(field: Field | undefined): field is Field {
  return canFilter(field);
}

function canFilter(field: Field | undefined): field is Field {
  return (
    field !== undefined &&
    isEditable(field.config) &&
    field.config.kind !== 'json' &&
    field.config.kind !== 'array'
  );
}

export function orderOf(
  view: TableView,
  { sort }: ListQuery,
): Record<string, 'asc' | 'desc'> {
  const descending = sort.startsWith('-');
  const key = descending ? sort.slice(1) : sort;
  const order: Record<string, 'asc' | 'desc'> = {};
  if (canSort(view.fieldOf(key))) {
    order[key] = descending ? 'desc' : 'asc';
  }
  for (const name of view.meta.primaryKey) {
    order[name] ??= 'asc';
  }
  return order;
}

export function whereOf(
  view: TableView,
  { search, deleted, filters }: ListQuery,
): Record<string, unknown> {
  const { deletedAt } = view.meta;
  return {
    and: [
      ...[...filters].map(([key, text]) => filterBy(view, key, text)),
      ...(search === '' ? [] : [searchFor(view, search)]),
      ...(deletedAt === undefined
        ? []
        : [{ [deletedAt]: deleted ? ne(null) : null }]),
    ],
  };
}

function filterBy(
  view: TableView,
  key: string,
  text: string,
): Record<string, unknown> {
  const { config } = view.meta.columns[key];
  try {
    return { [key]: valueOf(config, text) };
  } catch (error) {
    throw badRequest(`${key} ${reasonOf(error)}.`, { cause: error });
  }
}

function searchFor(view: TableView, search: string): Record<string, unknown> {
  const pattern = `%${search}%`;
  return {
    or: [
      ...view.searched.map(({ key }) => ({ [key]: ilike(pattern) })),
      ...foundByKey(view, search),
    ],
  };
}

function foundByKey(
  { meta: { primaryKey, columns } }: TableView,
  search: string,
): Record<string, unknown>[] {
  return primaryKey.flatMap((key) => {
    const { config } = columns[key];
    if (!isEditable(config)) {
      return [];
    }
    try {
      const value = valueOf(config, search);
      return isSafeToFind(config, value) ? [{ [key]: value }] : [];
    } catch (error) {
      reasonOf(error);
      return [];
    }
  });
}

function reasonOf(error: unknown): string {
  if (error instanceof InvalidValue) {
    return error.message;
  }
  throw error;
}

function textAt(query: RawQuery, name: string): string {
  const value = Object.hasOwn(query, name) ? query[name] : undefined;
  return (typeof value === 'string' ? value : value?.at(-1)) ?? '';
}
