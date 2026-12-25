import {
  badRequest,
  html,
  type Html,
  type RawQuery,
  type Reply,
} from '@tessellation/http';

import { layout, type Page, rowLink, tableLink } from './layout.js';
import {
  canSort,
  filterName,
  type ListQuery,
  orderOf,
  queryText,
  readQuery,
  whereOf,
} from './list-query.js';
import { unlessRejected } from './rejected-value.js';
import type { AdminRow, Field, TableView } from './table-view.js';
import { cellOf } from './values.js';

const ROWS = 50;
const NUMBERS = new Set(['id', 'integer', 'bigint', 'real', 'decimal']);

export async function listPage(
  page: Page,
  raw: RawQuery,
): Promise<Reply<Html>> {
  const { view, base } = page;
  const query = readQuery(view, raw);
  const rows = await unlessRejected(findRows(page, query), () => {
    throw badRequest('The database does not take this filter.');
  });
  const content = html`<div class="top">
      <h1>${view.label}</h1>
      ${
        view.canCreate
          ? html`<a class="button main" href="${tableLink(base, view)}/new"
              >Add</a
            >`
          : ''
      }
    </div>
    ${raw['done'] === 'deleted' ? html`<p class="note">Deleted.</p>` : ''}
    ${searchForm(view, query)}
    ${
      rows.length === 0
        ? html`<p class="dim">No rows.</p>`
        : rowTable(page, query, rows.slice(0, ROWS))
    }
    ${pager(query, rows.length > ROWS)}`;
  return layout(page, { title: view.label }, content);
}

async function findRows(page: Page, query: ListQuery): Promise<AdminRow[]> {
  const { site, view } = page;
  return site.rows(view).find({
    select: view.lightKeys,
    where: whereOf(view, query),
    orderBy: orderOf(view, query),
    limit: ROWS + 1,
    offset: (query.page - 1) * ROWS,
    with: relationsOf(page),
  });
}

function relationsOf({ site, view }: Page): object {
  return Object.fromEntries<object>(
    view.listed.flatMap(({ key }) => {
      const reference = site.referenceOf(view, key);
      return reference === undefined
        ? []
        : [[reference.relation, { select: reference.target.lightKeys }]];
    }),
  );
}

function searchForm(view: TableView, query: ListQuery): Html {
  const choices = view.fields.filter(
    ({ config }) =>
      config.mapping === undefined &&
      (config.values !== undefined || config.kind === 'boolean'),
  );
  const chosen = new Set(choices.map(({ key }) => key));
  const others = [...query.filters].filter(([key]) => !chosen.has(key));
  return html`<form class="row" role="search">
      <input
        type="search"
        name="q"
        value="${query.search}"
        placeholder="Search"
        aria-label="Search"
      />
      ${choices.map((field) => choiceFilter(field, query))}
      ${others.map(
        ([key, text]) =>
          html`<input
            type="hidden"
            name="${filterName(key)}"
            value="${text}"
          />`,
      )}
      ${
        view.meta.deletedAt === undefined
          ? ''
          : html`<label
              ><input
                type="checkbox"
                name="deleted"
                value="1"
                ${query.deleted ? html`checked` : ''}
              />
              Deleted</label
            >`
      }
      <input type="hidden" name="sort" value="${query.sort}" />
      <button>Search</button>
    </form>
    ${otherFilters(view, others)}`;
}

function otherFilters(
  view: TableView,
  filters: readonly (readonly [string, string])[],
): Html | '' {
  return filters.length === 0
    ? ''
    : html`<p>
        ${filters.map(
          ([key, text]) =>
            html`${view.fieldOf(key)?.label ?? key}: <b>${text}</b>. `,
        )}
        <a href="?">Show all</a>
      </p>`;
}

function choiceFilter({ key, label, config }: Field, query: ListQuery): Html {
  const current = query.filters.get(key);
  const choices: (readonly [string, string])[] =
    config.values === undefined
      ? [
          ['true', 'Yes'],
          ['false', 'No'],
        ]
      : config.values.map((value) => [value, value]);
  return html`<select name="${filterName(key)}" aria-label="${label}">
    <option value="">${label}: any</option>
    ${choices.map(
      ([value, text]) =>
        html`<option
          value="${value}"
          ${value === current ? html`selected` : ''}
        >
          ${label}: ${text}
        </option>`,
    )}
  </select>`;
}

function rowTable(
  page: Page,
  query: ListQuery,
  rows: readonly AdminRow[],
): Html {
  const { view } = page;
  const titled = view.options.title !== undefined;
  return html`<div class="wide">
    <table>
      <thead>
        <tr>
          ${titled ? html`<th></th>` : ''}
          ${view.listed.map((field) => heading(field, query))}
        </tr>
      </thead>
      <tbody>
        ${rows.map(
          (row) =>
            html`<tr>
              ${titled ? html`<td>${linked(page, row, view.titleOf(row))}</td>` : ''}
              ${view.listed.map((field, index) =>
                cell(page, { field, row, leads: index === 0 && !titled }),
              )}
            </tr>`,
        )}
      </tbody>
    </table>
  </div>`;
}

function heading(field: Field, query: ListQuery): Html {
  const { key, label } = field;
  const numeric = classOf(field);
  if (!canSort(field)) {
    return html`<th class="${numeric}">${label}</th>`;
  }
  const next = query.sort === key ? `-${key}` : key;
  const arrow = { [key]: ' ↑', [`-${key}`]: ' ↓' }[query.sort] ?? '';
  const link = queryText({ ...query, sort: next, page: 1 });
  return html`<th class="${numeric}">
    <a href="${link}">${label}${arrow}</a>
  </th>`;
}

function classOf({ key, config }: Field): string {
  return NUMBERS.has(config.kind) && !key.toLowerCase().endsWith('id')
    ? 'number'
    : '';
}

function linked({ base, view }: Page, row: AdminRow, text: string): Html {
  return view.hasPages
    ? html`<a href="${rowLink(base, view, row)}"
        >${text === '' ? '—' : text}</a
      >`
    : html`${text}`;
}

function cell(
  page: Page,
  { field, row, leads }: { field: Field; row: AdminRow; leads: boolean },
): Html {
  const { key, config } = field;
  const text = cellOf(config, row[key]);
  const content = leads ? linked(page, row, text) : referenceOr(page, key, row);
  return html`<td class="${classOf(field)}">
    ${content ?? (text === '' ? html`<span class="dim">—</span>` : text)}
  </td>`;
}

function referenceOr(
  { site, view, base }: Page,
  key: string,
  row: AdminRow,
): Html | undefined {
  const reference = site.referenceOf(view, key);
  const related = reference && row[reference.relation];
  if (reference === undefined || !isRow(related)) {
    return undefined;
  }
  const { target } = reference;
  return linked({ site, base, view: target }, related, target.titleOf(related));
}

function isRow(value: unknown): value is AdminRow {
  return typeof value === 'object' && value !== null;
}

function pager(query: ListQuery, more: boolean): Html | '' {
  if (query.page === 1 && !more) {
    return '';
  }
  const to = (page: number): string =>
    `?${queryText({ ...query, page }).slice(1)}`;
  return html`<p class="row">
    ${query.page > 1 ? html`<a href="${to(query.page - 1)}">Previous</a>` : ''}
    <span class="dim">Page ${query.page}</span>
    ${more ? html`<a href="${to(query.page + 1)}">Next</a>` : ''}
  </p>`;
}
