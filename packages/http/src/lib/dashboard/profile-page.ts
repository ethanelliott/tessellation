import { inject } from '@tessellation/core';

import { html, type Html } from '../html.js';
import { reply, type Reply } from '../reply.js';
import { layout, link, numberHeading, table } from './layout.js';
import {
  costliest,
  DashboardProfiles,
  type Frame,
  type FunctionCost,
  type RecordedProfile,
} from './profiles.js';

const FUNCTIONS = 30;
const SMALLEST_SHARE = 0.005;
const DEEPEST = 100;
const LENGTHS = [5, 10, 30, 60];

export function profilePage(): Reply<Html> {
  const { recordingUntil, latest } = inject(DashboardProfiles);
  const page = layout(
    { title: 'Profile', page: '/profile' },
    recordingUntil === undefined
      ? html`${recordForm()}${latest && results(latest)}`
      : html`<p>
          Recording. This page shows the result in
          ${Math.max(1, Math.ceil((recordingUntil - Date.now()) / 1000))}
          seconds.
        </p>`,
  );
  return reply(200, page, recordingUntil === undefined ? {} : { refresh: '1' });
}

function recordForm(): Html {
  return html`<p>
      Record what this process spends its time on, or what allocates the memory
      it keeps, while it works. It costs a few percent of its speed.
    </p>
    <form method="post" action="${link('/profile')}">
      <select name="kind" aria-label="What to record">
        <option value="cpu">Time</option>
        <option value="memory">Memory</option>
      </select>
      <select name="seconds" aria-label="How long to record">
        ${LENGTHS.map(
          (seconds) =>
            html`<option value="${seconds}">${seconds} seconds</option>`,
        )}
      </select>
      <button>Record</button>
    </form>`;
}

function results(profile: RecordedProfile): Html {
  const { kind, root, file } = profile;
  const whole = root.total;
  return html`<h2>
      ${kind === 'cpu' ? 'Busy for' : 'Allocated'} ${amount(kind, whole)}
    </h2>
    <p>
      <a href="${link('/profile/download')}" download="${file}">${file}</a>
      opens in Chrome DevTools and VS Code.
    </p>
    ${table(
      ['Function', 'Where', numberHeading('Itself'), numberHeading('In all')],
      costliest(root, FUNCTIONS).map((cost) => functionRow(cost, whole)),
      'Nothing ran.',
    )}
    <h2>Who called them</h2>
    <div class="wide">${flames(profile, whole)}</div>`;
}

function amount(kind: RecordedProfile['kind'], value: number): string {
  return kind === 'cpu'
    ? `${Math.round(value)} ms`
    : `${(value / 1024 ** 2).toFixed(1)} MB`;
}

function share(value: number, whole: number): string {
  return `${((100 * value) / Math.max(whole, 1)).toFixed(1)}%`;
}

function functionRow(
  { name, location, self, total }: FunctionCost,
  whole: number,
): Html {
  return html`<tr>
    <td><code>${name}</code></td>
    <td class="name"><code>${location}</code></td>
    <td class="number">${share(self, whole)}</td>
    <td class="number">${share(total, whole)}</td>
  </tr>`;
}

function flames({ kind, root }: RecordedProfile, whole: number): Html {
  const flame = (frame: Frame, parent: number, depth: number): Html | '' => {
    const { total } = frame;
    if (total < whole * SMALLEST_SHARE || depth > DEEPEST) {
      return '';
    }
    const title = `${frame.name} ${frame.location}\n${amount(kind, total)}, ${share(total, whole)}`;
    return html`<div class="flame" style="width: ${share(total, parent)}">
      <span title="${title}">${frame.name}</span>
      <div>
        ${frame.children.map((child) => flame(child, total, depth + 1))}
      </div>
    </div>`;
  };
  return html`<div class="flames">
    ${root.children.map((child) => flame(child, whole, 0))}
  </div>`;
}
