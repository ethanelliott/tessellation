import { describeValue } from './describe.js';

const ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Markup built with `html`, safe to send or to embed in other markup. */
export class Html {
  constructor(
    /** The markup. */
    readonly value: string,
  ) {}

  toString(): string {
    return this.value;
  }

  toJSON(): string {
    return this.value;
  }
}

function escape(text: string): string {
  return text.replaceAll(
    /[&<>"']/g,
    (character) => ESCAPES[character] ?? character,
  );
}

function render(value: unknown): string {
  if (value instanceof Html) {
    return value.value;
  }
  if (typeof value === 'string') {
    return escape(value);
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }
  if (value === null || value === undefined || typeof value === 'boolean') {
    return '';
  }
  if (value instanceof Date) {
    return escape(value.toISOString());
  }
  if (isIterable(value)) {
    let text = '';
    for (const item of value) {
      text += render(item);
    }
    return text;
  }
  throw new TypeError(
    `html\`...\` cannot render ${describeValue(value)}: pass a string, a number, html, or a list of them${value instanceof Promise ? ', and await promises first' : ''}.`,
  );
}

function isIterable(value: unknown): value is Iterable<unknown> {
  return (
    typeof value === 'object' && value !== null && Symbol.iterator in value
  );
}

interface HtmlTag {
  (strings: TemplateStringsArray, ...values: unknown[]): Html;
  /** Trusted markup, sent as is. Never pass it anything a user wrote. */
  unsafe: (markup: string) => Html;
}

/**
 * Builds HTML, escaping every interpolated string. Interpolated `html`
 * fragments are kept as markup, lists are rendered item by item, and
 * `null`, `undefined` and booleans render nothing. A handler can return the
 * result: it is sent as `text/html`.
 *
 * ```ts
 * const row = (recipe: Recipe) => html`<li>${recipe.name}</li>`;
 *
 * r.get('/recipes', {
 *   handler: async () => html`<ul>${(await inject(Recipes).all()).map(row)}</ul>`,
 * });
 * ```
 */
export const html: HtmlTag = Object.assign(
  (strings: TemplateStringsArray, ...values: unknown[]): Html => {
    let [text] = strings;
    for (let index = 0; index < values.length; index += 1) {
      text += render(values[index]) + strings[index + 1];
    }
    return new Html(text);
  },
  { unsafe: (markup: string) => new Html(markup) },
);
