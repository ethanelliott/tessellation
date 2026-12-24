import { inspect } from 'node:util';

import type { FinishedSpan } from '@tessellation/core';

import { html, type Html } from '../html.js';

export function milliseconds(value: number): string {
  if (value >= 1000) {
    return `${(value / 1000).toFixed(2)} s`;
  }
  return `${value.toFixed(value < 10 ? 2 : 0)} ms`;
}

export function durationOf({ startTime, endTime }: FinishedSpan): number {
  return endTime - startTime;
}

export function clock(value: Date | number): Html {
  const time = new Date(value);
  return html`<time datetime="${time}"
    >${time.toTimeString().slice(0, 8)}</time
  >`;
}

export function dump(value: unknown): string {
  return inspect(value, {
    depth: 10,
    breakLength: 100,
    maxArrayLength: 200,
    maxStringLength: 20_000,
  });
}
