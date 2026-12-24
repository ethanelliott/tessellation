import { inject, type LogRecord } from '@tessellation/core';
import { LOG_LEVELS } from '@tessellation/core/integration';

import { html, type Html } from '../html.js';
import { clock, dump } from './format.js';
import { DashboardHistory } from './history.js';
import { layout, link, table } from './layout.js';

export interface LogFilter {
  readonly search: string;
  readonly level: string;
}

export function logPage({ search, level }: LogFilter): Html {
  const lowest = LOG_LEVELS.findIndex((name) => name === level);
  const shown = inject(DashboardHistory)
    .logs()
    .filter(
      (record) =>
        LOG_LEVELS.indexOf(record.level) >= lowest &&
        `${record.logger} ${record.message}`
          .toLowerCase()
          .includes(search.toLowerCase()),
    );
  return layout(
    { title: 'Logs', page: '/logs', live: true },
    html`<form>
        <input
          type="search"
          name="search"
          value="${search}"
          placeholder="Message or logger"
          aria-label="Search"
        />
        <select name="level" aria-label="Lowest level">
          ${LOG_LEVELS.map(
            (name) =>
              html`<option ${name === level ? html`selected` : ''}>
                ${name}
              </option>`,
          )}
        </select>
        <button>Filter</button>
      </form>
      <section>
        ${logTable(shown, 'Nothing here. The logging.level setting decides what is logged.')}
      </section>`,
  );
}

export function logTable(records: readonly LogRecord[], empty: string): Html {
  return table(['Time', 'Level', 'Logger', 'Message'], records.map(row), empty);
}

function row({ time, level, logger, message, fields }: LogRecord): Html {
  const { traceId } = fields;
  const trace =
    typeof traceId === 'string'
      ? html` <a href="${link(`/traces/${traceId}`)}">Trace</a>`
      : '';
  return html`<tr>
    <td>${clock(time)}</td>
    <td class="${toneOf(level)}">${level}</td>
    <td>${logger}</td>
    <td class="name">
      <details>
        <summary>${message}</summary>
        <pre>${dump(fields)}</pre>
        ${trace}
      </details>
    </td>
  </tr>`;
}

function toneOf(level: string): string {
  if (level === 'error' || level === 'fatal') {
    return 'bad';
  }
  return level === 'warn' ? 'warn' : 'dim';
}
