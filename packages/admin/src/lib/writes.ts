import { audit } from '@tessellation/core';
import { HttpError, notFound } from '@tessellation/http';
import {
  constraintViolation,
  type ConstraintViolation,
  StaleRowError,
} from '@tessellation/orm';

import { isRejectedValue } from './rejected-value.js';
import type { Site } from './site.js';
import type { AdminRow, Field, TableView } from './table-view.js';
import { InvalidValue, textOf, valueOf } from './values.js';

export type Form = Readonly<Partial<Record<string, string>>>;

export class RefusedForm extends Error {
  override readonly name = 'RefusedForm';

  constructor(
    message: string,
    readonly problems: ReadonlyMap<string, string> = new Map(),
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

type Values = Record<string, unknown>;

export const editKey = (key: string): string => `to:${key}`;
export const shownKey = (key: string): string => `was:${key}`;

export async function createRow(
  site: Site,
  view: TableView,
  form: Form,
): Promise<AdminRow> {
  const given = view.fields.filter(
    ({ readOnly, optional, key }) =>
      !readOnly && !(optional && submitted(form, editKey(key)) === ''),
  );
  const values = readValues(given, form);
  return refusing('save', () =>
    site.transaction(async () => {
      const row: AdminRow = await site
        .rows(view)
        .insert(await prepared(view, values, undefined));
      await record('created', { view, row });
      return row;
    }),
  );
}

export async function updateRow(
  site: Site,
  { view, segment }: { view: TableView; segment: string },
  form: Form,
): Promise<AdminRow> {
  const changed = view.fields.filter(
    ({ key, readOnly, isKey }) =>
      !readOnly &&
      !isKey &&
      editKey(key) in form &&
      submitted(form, editKey(key)) !== submitted(form, shownKey(key)),
  );
  const values = readValues(changed, form);
  return refusing('save', () =>
    site.transaction(async () => {
      const row = await site.row(view, segment);
      if (changed.length === 0) {
        return row;
      }
      checkUnchanged(row, changed, form);
      const next = await prepared(view, values, row);
      const rows = site.rows(view);
      const saved: AdminRow | undefined =
        view.meta.version === undefined
          ? (await rows.update(view.whereRow(row), next)).at(0)
          : await rows.updateUnchanged(row, next);
      if (saved === undefined) {
        throw notFound('This row was deleted in the meantime.');
      }
      await record('updated', { view, row }, { columns: Object.keys(next) });
      return saved;
    }),
  );
}

export async function deleteRow(
  site: Site,
  view: TableView,
  row: AdminRow,
): Promise<void> {
  await refusing('delete', () =>
    site.transaction(async () => {
      await site.rows(view).delete(view.whereRow(row));
      await record('deleted', { view, row });
    }),
  );
}

export async function restoreRow(
  site: Site,
  view: TableView,
  row: AdminRow,
): Promise<void> {
  await refusing('save', () =>
    site.transaction(async () => {
      await site.rows(view).restore(view.whereRow(row));
      await record('restored', { view, row });
    }),
  );
}

export async function runAction(
  { view }: { view: TableView },
  row: AdminRow,
  name: string,
): Promise<void> {
  const { actions = {} } = view.options;
  if (!Object.hasOwn(actions, name)) {
    throw notFound(`${view.label} has no action ${name}.`);
  }
  await refusing('save', async () => {
    await actions[name](row);
  });
  await record('action', { view, row }, { action: name });
}

async function prepared(
  { options }: TableView,
  values: Values,
  row: AdminRow | undefined,
): Promise<Values> {
  return (await options.beforeSave?.(values, row)) ?? values;
}

async function record(
  action: string,
  { view, row }: { view: TableView; row: AdminRow },
  details: Values = {},
): Promise<void> {
  await audit(`admin.${action}`, {
    target: { type: view.name, id: view.keyText(row) },
    details,
  });
}

function submitted(form: Form, name: string): string {
  return (form[name] ?? '').replaceAll('\r\n', '\n');
}

function readValues(fields: readonly Field[], form: Form): Values {
  const values: Values = {};
  const problems = new Map<string, string>();
  for (const { key, config } of fields) {
    const text = submitted(form, editKey(key));
    try {
      values[key] = readValue(config, text);
    } catch (error) {
      if (!(error instanceof InvalidValue)) {
        throw error;
      }
      problems.set(key, error.message);
    }
  }
  if (problems.size > 0) {
    throw new RefusedForm('Some values are not right.', problems);
  }
  return values;
}

function readValue(config: Field['config'], text: string): unknown {
  if (text !== '') {
    return valueOf(config, text);
  }
  if (config.nullable) {
    return null;
  }
  if (config.kind === 'text' && config.values === undefined) {
    return '';
  }
  throw new InvalidValue('is required');
}

function checkUnchanged(
  row: AdminRow,
  changed: readonly Field[],
  form: Form,
): void {
  const problems = new Map(
    changed.flatMap(({ key, config }) => {
      const now = textOf(config, row[key]);
      return now === submitted(form, shownKey(key))
        ? []
        : [[key, `was changed to "${now}" in the meantime`] as const];
    }),
  );
  if (problems.size > 0) {
    throw new RefusedForm(
      'Someone else changed this row while you did. Open it again to see it as it is now.',
      problems,
    );
  }
}

async function refusing<R>(
  doing: 'save' | 'delete',
  work: () => Promise<R>,
): Promise<R> {
  try {
    return await work();
  } catch (error) {
    const reason = reasonFor(error, doing);
    if (reason === undefined) {
      throw error;
    }
    throw new RefusedForm(reason, undefined, { cause: error });
  }
}

function reasonFor(
  error: unknown,
  doing: 'save' | 'delete',
): string | undefined {
  if (error instanceof HttpError) {
    return error.status < 500 && error.status !== 404
      ? error.message
      : undefined;
  }
  if (error instanceof StaleRowError) {
    return 'Someone else changed this row while you did. Open it again to see it as it is now.';
  }
  const broken = constraintViolation(error);
  if (broken !== undefined) {
    return brokenRule(broken, doing);
  }
  return isRejectedValue(error)
    ? `The database does not take this: ${error.message}.`
    : undefined;
}

function brokenRule(
  { kind, columns, constraint }: ConstraintViolation,
  doing: 'save' | 'delete',
): string {
  const named = columns.length === 0 ? 'value' : columns.join(' and ');
  if (kind === 'reference') {
    return doing === 'delete'
      ? 'Other rows still refer to this one.'
      : `There is no row for this ${named}.`;
  }
  if (kind === 'check') {
    return `This breaks the rule ${constraint ?? 'of the table'}.`;
  }
  return kind === 'unique'
    ? `Another row has this ${named} already.`
    : `A ${named} is required.`;
}
