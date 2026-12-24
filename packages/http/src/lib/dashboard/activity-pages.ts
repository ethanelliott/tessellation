import { type FinishedSpan, inject } from '@tessellation/core';

import { notFound } from '../errors.js';
import { html, type Html } from '../html.js';
import { clock, dump, durationOf, milliseconds } from './format.js';
import { type Activity, DashboardHistory } from './history.js';
import { layout, link, numberHeading, table } from './layout.js';
import { logTable } from './log-page.js';
import {
  attribute,
  countRepeats,
  type NestedSpan,
  nestSpans,
} from './spans.js';

export interface ActivityFilter {
  readonly search: string;
  readonly failed: boolean;
}

export function activityPage({ search, failed }: ActivityFilter): Html {
  const shown = inject(DashboardHistory)
    .activities()
    .filter(
      ({ root, traceId }) =>
        (!failed || hasFailed(root)) &&
        `${titleOf(root)} ${traceId}`
          .toLowerCase()
          .includes(search.toLowerCase()),
    );
  return layout(
    { title: 'Activity', page: '', live: true },
    html`<form>
        <input
          type="search"
          name="search"
          value="${search}"
          placeholder="Path, name or trace id"
          aria-label="Search"
        />
        <label
          ><input
            type="checkbox"
            name="failed"
            value="true"
            ${failed ? html`checked` : ''}
          />
          Failed only</label
        >
        <button>Filter</button>
      </form>
      <section>
        ${table(
          [
            'Time',
            'What',
            'Status',
            numberHeading('Queries'),
            numberHeading('Logs'),
            numberHeading('Duration'),
          ],
          shown.map(activityRow),
          'Nothing yet. Requests, job runs and queue messages show up here as they finish.',
        )}
      </section>`,
  );
}

function activityRow({ traceId, root, spans, logs }: Activity): Html {
  const queries = spans.filter(isQuery).length;
  return html`<tr>
    <td>${clock(root.startTime)}</td>
    <td class="name">
      <a href="${link(`/traces/${traceId}`)}">${titleOf(root)}</a>
    </td>
    <td>${statusOf(root)}</td>
    <td class="number">${queries}</td>
    <td class="number">${logs.length}</td>
    <td class="number">${milliseconds(durationOf(root))}</td>
  </tr>`;
}

export function tracePage(traceId: string): Html {
  const found = inject(DashboardHistory).find(traceId);
  if (found === undefined) {
    throw notFound(
      'This trace is not kept any more, or has not finished. dashboard.history sets how many are kept.',
    );
  }
  const { root, spans, logs, dropped } = found;
  return layout(
    { title: titleOf(root), page: '' },
    html`<p>
        ${statusOf(root)} at ${clock(root.startTime)}, in
        ${milliseconds(durationOf(root))}. Trace <code>${traceId}</code>.
      </p>
      ${dropped === 0 ? '' : html`<p class="warn">${dropped} more spans and log records were not kept.</p>`}
      ${repeats(spans)}
      <h2>Timeline</h2>
      ${timeline(nestSpans(spans))}
      <h2>Logs</h2>
      ${logTable(logs, 'Nothing was logged.')}`,
  );
}

function repeats(spans: readonly FinishedSpan[]): Html | undefined {
  const repeated = countRepeats(spans);
  return repeated.length === 0
    ? undefined
    : html`<h2>Repeated queries</h2>
        <p>
          The same statement ran several times. Loading the rows in one query is
          usually faster.
        </p>
        ${repeated.map(({ text, count }) => html`<pre><span class="warn">${count}×</span> ${text}</pre>`)}`;
}

function timeline(spans: readonly NestedSpan[]): Html {
  const start = Math.min(...spans.map(({ span }) => span.startTime));
  const end = Math.max(...spans.map(({ span }) => span.endTime));
  const total = Math.max(end - start, 0.01);
  const percent = (value: number): string =>
    `${((value / total) * 100).toFixed(2)}%`;
  return table(
    ['Span', 'When', numberHeading('Duration')],
    spans.map(
      ({ span, depth }) =>
        html`<tr>
          <td class="name" style="padding-left: ${Math.min(depth, 12) * 18}px">
            <details>
              <summary>
                ${span.name}${depth > 0 && span.status === 'error' ? html` <span class="bad">failed</span>` : ''}
              </summary>
              <pre>
${dump({
                  ...(span.statusMessage === undefined
                    ? {}
                    : { error: span.statusMessage }),
                  ...span.attributes,
                })}</pre>
            </details>
          </td>
          <td>
            <div class="bar">
              <i
                ${span.status === 'error' ? html`class="bad"` : ''}
                style="--from: ${percent(span.startTime - start)}; --size: ${percent(durationOf(span))}"
              ></i>
            </div>
          </td>
          <td class="number">${milliseconds(durationOf(span))}</td>
        </tr>`,
    ),
    'No spans.',
  );
}

function titleOf(span: FinishedSpan): string {
  const path = attribute(span, 'url.path');
  const method = attribute(span, 'http.request.method');
  return span.kind === 'server' && path !== undefined && method !== undefined
    ? `${method} ${path}`
    : span.name;
}

function statusOf(root: FinishedSpan): Html {
  const status = attribute(root, 'http.response.status_code');
  if (typeof status !== 'number') {
    return hasFailed(root) ? html`<span class="bad">Failed</span>` : html`Done`;
  }
  return html`<span class="${toneOf(status)}">${status}</span>`;
}

function toneOf(status: number): string {
  if (status < 400) {
    return '';
  }
  return status < 500 ? 'warn' : 'bad';
}

function hasFailed(span: FinishedSpan): boolean {
  const code = attribute(span, 'http.response.status_code');
  return span.status === 'error' || (typeof code === 'number' && code >= 400);
}

function isQuery(span: FinishedSpan): boolean {
  return attribute(span, 'db.query.text') !== undefined;
}
