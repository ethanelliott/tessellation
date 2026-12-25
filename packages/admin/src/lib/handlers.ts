import {
  type HttpRequest,
  notFound,
  redirect,
  type Reply,
} from '@tessellation/http';

import { type Page, rowLink, tableLink } from './layout.js';
import { rowPage } from './row-page.js';
import type { Site } from './site.js';
import type { AdminRow } from './table-view.js';
import {
  createRow,
  deleteRow,
  type Form,
  RefusedForm,
  restoreRow,
  runAction,
  updateRow,
} from './writes.js';

export interface RowContext {
  readonly request: HttpRequest;
  readonly params: { readonly table: string; readonly key: string };
}

export function baseOf(request: HttpRequest, segments: number): string {
  const path = request.path.replace(/\/$/, '');
  return segments === 0 ? path : path.split('/').slice(0, -segments).join('/');
}

export function pageOf(
  site: Site,
  { request, params }: { request: HttpRequest; params: { table: string } },
  segments: number,
): Page {
  return {
    site,
    view: site.view(params.table),
    base: baseOf(request, segments),
  };
}

export function newPage(page: Page): Promise<Reply> {
  return rowPage(creating(page), undefined);
}

export async function create(page: Page, form: Form): Promise<Reply> {
  const { site, view, base } = creating(page);
  try {
    const row = await createRow(site, view, form);
    return redirect(
      view.hasPages
        ? `${rowLink(base, view, row)}?done=created`
        : tableLink(base, view),
      303,
    );
  } catch (error) {
    return rowPage(page, undefined, { refused: refusedBy(error, form) });
  }
}

export async function save(
  site: Site,
  context: RowContext,
  form: Form,
): Promise<Reply> {
  const page = pageOf(site, context, 3);
  const { view, base } = page;
  const segment = context.params.key;
  try {
    const row = await updateRow(site, { view, segment }, form);
    return redirect(`${rowLink(base, view, row)}?done=saved`, 303);
  } catch (error) {
    return rowPage(page, await site.row(view, segment), {
      refused: refusedBy(error, form),
    });
  }
}

export async function remove(site: Site, context: RowContext): Promise<Reply> {
  const page = pageOf(site, context, 4);
  checkDeletes(page);
  return changing(page, context, async (row) => {
    await deleteRow(site, page.view, row);
    return `${tableLink(page.base, page.view)}?done=deleted`;
  });
}

export async function restore(site: Site, context: RowContext): Promise<Reply> {
  const page = pageOf(site, context, 4);
  checkDeletes(page);
  return changing(page, context, async (row) => {
    await restoreRow(site, page.view, row);
    return `${rowLink(page.base, page.view, row)}?done=restored`;
  });
}

export async function act(
  site: Site,
  context: RowContext,
  name: string,
): Promise<Reply> {
  const page = pageOf(site, context, 4);
  return changing(page, context, async (row) => {
    await runAction(page, row, name);
    return `${rowLink(page.base, page.view, row)}?done=action`;
  });
}

async function changing(
  page: Page,
  { params }: RowContext,
  change: (row: AdminRow) => Promise<string>,
): Promise<Reply> {
  const row = await page.site.row(page.view, params.key);
  try {
    return redirect(await change(row), 303);
  } catch (error) {
    return rowPage(page, row, { refused: refusedBy(error, {}) });
  }
}

function refusedBy(
  error: unknown,
  form: Form,
): { error: RefusedForm; form: Form } {
  if (error instanceof RefusedForm) {
    return { error, form };
  }
  throw error;
}

function creating(page: Page): Page {
  if (!page.view.canCreate) {
    throw notFound(`${page.view.label} takes no new rows here.`);
  }
  return page;
}

function checkDeletes({ view }: Page): void {
  if (!view.canDelete) {
    throw notFound(`Rows of ${view.label} cannot be deleted here.`);
  }
}
