import { html, type Html, type Reply } from '@tessellation/http';

import { layout, type Page, rowLink, tableLink } from './layout.js';
import { filterName } from './list-query.js';
import type { Choice } from './site.js';
import type { AdminRow, Field } from './table-view.js';
import { cellOf, textOf } from './values.js';
import { editKey, type Form, type RefusedForm, shownKey } from './writes.js';

const DONE: Readonly<Partial<Record<string, string>>> = {
  created: 'Added.',
  saved: 'Saved.',
  restored: 'Restored.',
  action: 'Done.',
};

const INPUTS: Readonly<Partial<Record<string, string>>> = {
  timestamp: 'datetime-local',
  date: 'date',
};

export interface Refused {
  readonly error: RefusedForm;
  readonly form: Form;
}

interface Shown {
  readonly page: Page;
  readonly row: AdminRow | undefined;
  readonly refused: Refused | undefined;
}

export async function rowPage(
  page: Page,
  row: AdminRow | undefined,
  { refused, done = '' }: { refused?: Refused; done?: string } = {},
): Promise<Reply<Html>> {
  const { view, base } = page;
  const title = row === undefined ? 'Add a row' : view.titleOf(row);
  const shown: Shown = { page, row, refused };
  const editable = view.fields.some(
    ({ readOnly, isKey }) => !readOnly && (row === undefined || !isKey),
  );
  const fields = await Promise.all(
    view.fields
      .filter(({ readOnly }) => row !== undefined || !readOnly)
      .map((field) => control(shown, field)),
  );
  const content = html`<div class="top">
      <div>
        <a href="${tableLink(base, view)}">${view.label}</a>
        <h1>${title}</h1>
      </div>
      ${row === undefined ? '' : restore(page, row)}
    </div>
    ${notice(refused?.error, DONE[done])}
    <form method="post">
      <div class="fields">
        ${fields}
        <span></span>
        ${editable ? html`<span><button class="main">Save</button></span>` : ''}
      </div>
    </form>
    ${row === undefined ? '' : html`${related(page, row)}${actions(page, row)}`}`;
  return layout(page, { title, status: refused ? 422 : 200 }, content);
}

function notice(
  error: RefusedForm | undefined,
  done: string | undefined,
): Html | '' {
  if (error !== undefined) {
    return html`<p class="note bad" role="alert">${error.message}</p>`;
  }
  return done === undefined ? '' : html`<p class="note">${done}</p>`;
}

async function control(shown: Shown, field: Field): Promise<Html> {
  const { row, refused, page } = shown;
  const { key, label, config, readOnly, isKey } = field;
  if (row !== undefined && (readOnly || isKey)) {
    return html`<span class="label">${label}</span>
      <div>${readOnlyValue(page, field, row)}</div>`;
  }
  const was = textOf(config, row === undefined ? initial(field) : row[key]);
  const before = refused?.form[shownKey(key)] ?? was;
  const text = refused?.form[editKey(key)] ?? was;
  const problem = refused?.error.problems.get(key);
  const input = await inputFor(page, field, { text, problem });
  return html`<label for="${key}">${label}</label>
    <span>
      ${input}
      ${problem === undefined ? '' : html`<small class="bad">${label} ${problem}.</small>`}
      ${row === undefined ? blankNote(field) : hidden(shownKey(key), before)}
    </span>`;
}

function initial({ config }: Field): unknown {
  return config.default?.kind === 'value' ? config.default.value : undefined;
}

function blankNote({ config }: Field): Html | '' {
  return config.defaultFn === undefined
    ? ''
    : html`<small class="dim">Leave blank for the default.</small>`;
}

function hidden(name: string, value: string): Html {
  return html`<input type="hidden" name="${name}" value="${value}" />`;
}

function readOnlyValue(
  { site, view, base }: Page,
  { key, config }: Field,
  row: AdminRow,
): Html {
  const text =
    config.kind === 'boolean' || config.kind === 'timestamp'
      ? cellOf(config, row[key])
      : textOf(config, row[key]);
  const reference = site.referenceOf(view, key);
  if (text === '') {
    return html`<span class="dim">—</span>`;
  }
  return reference?.target.hasPages === true &&
    reference.target.meta.primaryKey.join(',') === reference.to
    ? html`<a
        href="${rowLink(base, reference.target, { [reference.to]: row[key] })}"
        >${text}</a
      >`
    : html`${text}`;
}

interface Given {
  readonly text: string;
  readonly problem: string | undefined;
}

async function inputFor(
  { site, view }: Page,
  field: Field,
  given: Given,
): Promise<Html> {
  const { key, config } = field;
  const reference = site.referenceOf(view, key);
  const choices = reference && (await site.choices(reference));
  if (choices !== undefined) {
    return select(field, given, referenceChoices(config, choices, given.text));
  }
  if (config.kind === 'boolean') {
    return select(field, given, [
      ['true', 'Yes'],
      ['false', 'No'],
    ]);
  }
  if (config.values !== undefined) {
    return select(
      field,
      given,
      config.values.map((value) => [value, value]),
    );
  }
  return isLong(field) ? textarea(field, given) : textInput(field, given);
}

function referenceChoices(
  config: Field['config'],
  choices: readonly Choice[],
  text: string,
): [string, string][] {
  const listed = choices.map(({ value, title }): [string, string] => [
    textOf(config, value),
    title,
  ]);
  return text === '' || listed.some(([value]) => value === text)
    ? listed
    : [[text, text], ...listed];
}

function isLong({ config, isKey }: Field): boolean {
  const { kind, unique, index } = config;
  return (
    kind === 'json' ||
    kind === 'array' ||
    (kind === 'text' && !isKey && !unique && !index)
  );
}

function attributes({ key }: Field, { problem }: Given): Html {
  return html`id="${key}" name="${editKey(key)}"
  ${problem === undefined ? '' : html`aria-invalid="true"`}`;
}

function select(
  field: Field,
  given: Given,
  choices: readonly (readonly [string, string])[],
): Html {
  const blank = field.optional || given.text === '';
  return html`<select ${attributes(field, given)}>
    ${blank ? html`<option value="">—</option>` : ''}
    ${choices.map(
      ([value, text]) =>
        html`<option
          value="${value}"
          ${value === given.text ? html`selected` : ''}
        >
          ${text}
        </option>`,
    )}
  </select>`;
}

function textarea(field: Field, given: Given): Html {
  const code = field.config.kind === 'text' ? '' : 'code';
  const open = html`<textarea class="${code}" ${attributes(field, given)}>`;
  const text = html`${given.text}`;
  return html.unsafe(`${open.value}\n${text.value}</textarea>`);
}

function textInput(field: Field, given: Given): Html {
  const type = INPUTS[field.config.kind] ?? 'text';
  return html`<input
      type="${type}"
      step="0.001"
      value="${given.text}"
      ${attributes(field, given)}
    />
    ${type === 'datetime-local' ? html`<small class="dim">In UTC.</small>` : ''}`;
}

function related({ site, view, base }: Page, row: AdminRow): Html | '' {
  const links = site.relatedTo(view).map(({ view: target, key, from }) => {
    const config = target.meta.columns[key].config;
    const query = new URLSearchParams({
      [filterName(key)]: textOf(config, row[from]),
    });
    return html`<a
      class="button"
      href="${tableLink(base, target)}?${String(query)}"
      >${target.label}</a
    >`;
  });
  return links.length === 0
    ? ''
    : html`<h2>Related</h2>
        <div class="row">${links}</div>`;
}

function restore({ view, base }: Page, row: AdminRow): Html | '' {
  const { deletedAt } = view.meta;
  return deletedAt === undefined || row[deletedAt] === null || !view.canDelete
    ? ''
    : html`<form method="post" action="${rowLink(base, view, row)}/restore">
        <span class="bad">Deleted.</span> <button>Restore</button>
      </form>`;
}

function actions({ view, base }: Page, row: AdminRow): Html {
  const link = rowLink(base, view, row);
  const { deletedAt } = view.meta;
  const names = Object.keys(view.options.actions ?? {});
  const canDelete =
    view.canDelete && (deletedAt === undefined || row[deletedAt] === null);
  return html`${
    names.length === 0
      ? ''
      : html`<h2>Actions</h2>
          <form class="row" method="post" action="${link}/action">
            ${names.map(
              (name) =>
                html`<button name="action" value="${name}">${name}</button>`,
            )}
          </form>`
  }
  ${
    canDelete
      ? html`<h2>Delete</h2>
          <details>
            <summary>Delete this row…</summary>
            <form method="post" action="${link}/delete">
              <button class="bad">Delete it</button>
            </form>
          </details>`
      : ''
  }`;
}
