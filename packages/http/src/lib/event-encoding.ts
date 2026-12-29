import { settings } from '@tessellation/core';

import { Html } from './html.js';

/** One server-sent event. */
export interface ServerSentEvent {
  /** Sent as is if a string or `html`, otherwise as JSON. */
  data?: unknown;
  /** The event type, for `addEventListener(type)` in the browser. */
  event?: string;
  /** Sent back by the browser in `Last-Event-ID` when it reconnects. */
  id?: string;
  /** How long the browser waits before reconnecting, such as `5s`. */
  retry?: settings.Duration;
  /** A comment line, ignored by clients. */
  comment?: string;
}

/** Encodes one event in the `text/event-stream` format. */
export function encodeEvent(event: ServerSentEvent): string {
  let text = '';
  if (event.comment !== undefined) {
    text += prefixLines(':', event.comment);
  }
  if (event.event !== undefined) {
    text += `event: ${singleLine(event.event, 'event')}\n`;
  }
  if (event.id !== undefined) {
    text += `id: ${eventId(event.id)}\n`;
  }
  if (event.retry !== undefined) {
    text += `retry: ${retryDelay(event.retry)}\n`;
  }
  if (event.data !== undefined) {
    text += prefixLines('data:', eventData(event.data));
  }
  return `${text}\n`;
}

function prefixLines(field: string, value: string): string {
  let text = '';
  for (const line of value.split(/\r\n|\r|\n/)) {
    text += `${field} ${line}\n`;
  }
  return text;
}

function eventId(id: string): string {
  if (id.includes('\0')) {
    throw new TypeError('A server-sent event id cannot contain NUL.');
  }
  return singleLine(id, 'id');
}

function retryDelay(value: settings.Duration): number {
  const retry = settings.toMilliseconds(value, 'server-sent event retry');
  if (!Number.isSafeInteger(retry)) {
    throw new TypeError(
      `A server-sent event retry must be a whole number of milliseconds, not ${retry}.`,
    );
  }
  return retry;
}

export function eventData(value: unknown): string {
  const data =
    typeof value === 'string' || value instanceof Html
      ? String(value)
      : JSON.stringify(value);
  if (typeof data !== 'string') {
    throw new TypeError('The server-sent event data cannot be sent as JSON.');
  }
  return data;
}

function singleLine(value: string, field: string): string {
  if (/[\r\n]/.test(value)) {
    throw new TypeError(
      `A server-sent event ${field} cannot contain a line break.`,
    );
  }
  return value;
}
