import { ApplicationConfig, inject } from '@tessellation/core';
import { html, type Html, reply, type Reply } from '@tessellation/http';

import type { Site } from './site.js';
import type { TableView } from './table-view.js';

const STYLE = `
:root { color-scheme: light dark; --line: light-dark(#e2e5ea, #30353d); --soft: light-dark(#f5f6f8, #1b1f25); --dim: light-dark(#5b6472, #9aa4b2); --accent: light-dark(#2457d6, #7da2ff); --bad: light-dark(#b42318, #ff8a7a); --good: light-dark(#1a7f4b, #6bd39c); }
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.5 system-ui, sans-serif; background: light-dark(#fff, #14171b); color: light-dark(#1b2028, #e6e9ee); }
.page { display: grid; grid-template-columns: 200px minmax(0, 1fr); min-height: 100vh; }
.side { padding: 16px 12px; border-right: 1px solid var(--line); }
.side strong { display: block; padding: 0 10px 12px; overflow-wrap: anywhere; }
.side a { display: block; padding: 5px 10px; border-radius: 6px; color: inherit; text-decoration: none; }
.side a:hover, .side a[aria-current] { background: var(--soft); }
.side a[aria-current] { color: var(--accent); font-weight: 600; }
main { padding: 16px 28px 48px; min-width: 0; }
h1 { font-size: 20px; margin: 0; overflow-wrap: anywhere; }
h2 { font-size: 15px; margin: 28px 0 8px; }
a { color: var(--accent); }
.top { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 12px; }
.wide { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; }
th { text-align: left; font-weight: 600; white-space: nowrap; }
th a { color: var(--dim); text-decoration: none; }
th, td { padding: 7px 16px 7px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
tbody tr:hover { background: var(--soft); }
.number { text-align: right; font-variant-numeric: tabular-nums; }
.dim { color: var(--dim); }
.bad { color: var(--bad); }
.note { padding: 8px 12px; border-radius: 6px; background: var(--soft); border-left: 3px solid var(--good); max-width: 720px; }
.note.bad { border-color: var(--bad); }
.fields { display: grid; grid-template-columns: minmax(120px, 180px) minmax(0, 540px); gap: 10px 16px; align-items: start; }
.fields > label, .fields > .label { padding-top: 5px; color: var(--dim); }
.fields > div { padding-top: 5px; overflow-wrap: anywhere; white-space: pre-wrap; }
.fields small { display: block; }
input, select, textarea, button, .button { font: inherit; padding: 5px 10px; border: 1px solid var(--line); border-radius: 6px; background: transparent; color: inherit; }
option { background: light-dark(#fff, #14171b); }
textarea, .fields input, .fields select { width: 100%; }
textarea { field-sizing: content; min-height: 34px; max-height: 480px; resize: vertical; display: block; }
textarea.code { font-family: ui-monospace, monospace; font-size: 12.5px; }
[aria-invalid] { border-color: var(--bad); }
button, .button { cursor: pointer; background: var(--soft); text-decoration: none; }
button.main, .button.main { background: var(--accent); border-color: var(--accent); color: light-dark(#fff, #14171b); }
details > summary { cursor: pointer; color: var(--dim); }
details > form { margin-top: 8px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
@media (max-width: 700px) {
  .page { grid-template-columns: minmax(0, 1fr); align-content: start; }
  .side { display: flex; flex-wrap: wrap; border-right: 0; border-bottom: 1px solid var(--line); }
  .side strong { width: 100%; padding-bottom: 4px; }
  main { padding: 16px; }
  .fields { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  .fields > :is(label, .label) { padding-top: 10px; }
}
`;

const style = html.unsafe(`<style>${STYLE}</style>`);

const HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy': [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
};

export interface Page {
  readonly site: Site;
  readonly base: string;
  readonly view: TableView;
}

export function tableLink(base: string, view: TableView): string {
  return `${base}/${encodeURIComponent(view.name)}`;
}

export function rowLink(
  base: string,
  view: TableView,
  row: Readonly<Record<string, unknown>>,
): string {
  return `${tableLink(base, view)}/rows/${view.keySegment(row)}`;
}

export function layout(
  { site, base, view }: Page,
  { title, status = 200 }: { title: string; status?: number },
  content: Html,
): Reply<Html> {
  const name = site.name ?? inject(ApplicationConfig).name;
  const links = site.views.map(
    (each) =>
      html`<a
        href="${tableLink(base, each)}"
        ${each === view ? html`aria-current="page"` : ''}
        >${each.label}</a
      >`,
  );
  const page = html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title} · ${name}</title>
        ${style}
      </head>
      <body>
        <div class="page">
          <nav class="side"><strong>${name}</strong>${links}</nav>
          <main>${content}</main>
        </div>
      </body>
    </html>`;
  return reply(status, page, HEADERS);
}
