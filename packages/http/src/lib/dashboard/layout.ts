import { createHash } from 'node:crypto';

import { ApplicationConfig, inject } from '@tessellation/core';

import { joinPaths } from '../compile.js';
import { html, type Html } from '../html.js';
import { DashboardConfig } from './config.js';

const PAGES = [
  ['', 'Activity'],
  ['/logs', 'Logs'],
  ['/jobs', 'Jobs'],
  ['/routes', 'Routes'],
  ['/config', 'Config'],
  ['/health', 'Health'],
  ['/profile', 'Profile'],
] as const;

const SCRIPT = `
const { changes } = document.body.dataset;
if (changes) {
  new EventSource(changes).addEventListener('change', async () => {
    if (document.querySelector('main details[open]')) return;
    const response = await fetch(location.href);
    if (!response.ok) return;
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    document.querySelector('main section').replaceWith(page.querySelector('main section'));
  });
}
`;

const STYLE = `
:root { color-scheme: light dark; --line: light-dark(#e2e5ea, #30353d); --soft: light-dark(#f5f6f8, #1b1f25); --dim: light-dark(#5b6472, #9aa4b2); --accent: light-dark(#2457d6, #7da2ff); --bad: light-dark(#b42318, #ff8a7a); --warn: light-dark(#8a5a00, #f0b849); }
* { box-sizing: border-box; }
body { margin: 0; font: 14px/1.5 system-ui, sans-serif; background: light-dark(#fff, #14171b); color: light-dark(#1b2028, #e6e9ee); }
header { display: flex; flex-wrap: wrap; gap: 4px 20px; align-items: center; padding: 10px 24px; border-bottom: 1px solid var(--line); }
nav { display: flex; flex-wrap: wrap; gap: 4px; }
nav a { padding: 4px 10px; border-radius: 6px; color: inherit; text-decoration: none; }
nav a:hover, nav a[aria-current] { background: var(--soft); }
nav a[aria-current] { color: var(--accent); }
main { padding: 16px 24px 48px; max-width: 1400px; margin: auto; }
h1 { font-size: 20px; margin: 0 0 12px; }
h2 { font-size: 15px; margin: 28px 0 8px; }
a { color: var(--accent); }
p { color: var(--dim); max-width: 75ch; }
.wide { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; }
th { text-align: left; font-weight: 600; color: var(--dim); }
th, td { padding: 6px 12px 6px 0; border-bottom: 1px solid var(--line); vertical-align: top; }
td.number, th.number { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td.name { overflow-wrap: anywhere; min-width: 200px; }
time, code, pre { font-family: ui-monospace, monospace; font-size: 12.5px; }
pre { margin: 6px 0; padding: 10px 12px; background: var(--soft); border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
summary { cursor: pointer; }
form { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; align-items: center; }
td form { margin: 0; }
input, select, button { font: inherit; padding: 4px 10px; border: 1px solid var(--line); border-radius: 6px; background: transparent; color: inherit; }
button { cursor: pointer; background: var(--soft); }
.bad { color: var(--bad); font-weight: 600; }
.warn { color: var(--warn); font-weight: 600; }
.dim { color: var(--dim); }
.bar { position: relative; min-width: 240px; height: 18px; }
.bar i { position: absolute; top: 4px; height: 10px; min-width: 2px; left: var(--from); width: var(--size); background: var(--accent); border-radius: 2px; }
.bar i.bad { background: var(--bad); }
.flames, .flame > div { display: flex; }
.flames { min-width: 800px; }
.flame { min-width: 0; flex: none; }
.flame > span { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 11.5px; padding: 0 4px; margin: 0 1px 1px 0; border-radius: 2px; background: color-mix(in oklab, var(--accent) 22%, transparent); }
.flame > span:hover { background: color-mix(in oklab, var(--accent) 45%, transparent); }
`;

const style = html.unsafe(`<style>${STYLE}</style>`);
const script = html.unsafe(`<script type="module">${SCRIPT}</script>`);
const scriptHash = createHash('sha256').update(SCRIPT).digest('base64');

export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  `script-src 'sha256-${scriptHash}'`,
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function link(path: string): string {
  return joinPaths(inject(DashboardConfig).path, path);
}

export function layout(
  {
    title,
    page,
    live = false,
  }: { title: string; page: string; live?: boolean },
  content: Html,
): Html {
  const app = inject(ApplicationConfig).name;
  const items = PAGES.map(
    ([path, label]) =>
      html`<a
        href="${link(path)}"
        ${path === page ? html`aria-current="page"` : ''}
        >${label}</a
      >`,
  );
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title} · ${app}</title>
        ${style}
      </head>
      <body data-changes="${live ? link('/changes') : ''}">
        <header>
          <strong>${app}</strong>
          <nav>${items}</nav>
        </header>
        <main>
          <h1>${title}</h1>
          ${content}
        </main>
        ${script}
      </body>
    </html>`;
}

export function table(
  headings: readonly (Html | string)[],
  rows: readonly Html[],
  empty: string,
): Html {
  return rows.length === 0
    ? html`<p>${empty}</p>`
    : html`<div class="wide">
        <table>
          <thead>
            <tr>
              ${headings.map((heading) =>
                typeof heading === 'string'
                  ? html`<th>${heading}</th>`
                  : heading,
              )}
            </tr>
          </thead>
          <tbody>
            ${rows}
          </tbody>
        </table>
      </div>`;
}

export const numberHeading = (text: string): Html =>
  html`<th class="number">${text}</th>`;
