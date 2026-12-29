import { setTimeout as sleep } from 'node:timers/promises';

import { settings } from '@tessellation/core';

/** Options of `watch()` on a stream opened with the push form of `sse()`. */
export interface EventWatchOptions<T> {
  /** How long to wait between two looks, such as `2s`. */
  every: settings.Duration;
  /** The type of the events, for `addEventListener(type)` in the browser. */
  event?: string;
  /** Ends the stream after the first value it accepts. That value is still sent. */
  until?: (value: T) => boolean;
  /**
   * Called when a look fails, to send something else. The stream goes on, and
   * the next value is sent even if it is the same as before. Without it, the
   * stream ends.
   */
  onError?: (error: unknown) => void;
  /** Turns a value into the event's data. Defaults to JSON. A value is sent when this differs from last time. */
  encode?: (value: T) => string;
}

/** Looks at the value that `watch()` sends. */
export type EventLook<T> = (context: {
  /** Aborted when the stream ends or the watching stops. */
  readonly signal: AbortSignal;
}) => T | Promise<T>;

interface WatchSettings<T> extends Pick<
  EventWatchOptions<T>,
  'until' | 'onError'
> {
  readonly every: number;
  readonly encode: (value: T) => string;
}

interface Watcher {
  readonly signal: AbortSignal;
  readonly send: (data: string) => unknown;
  readonly end: () => void;
}

export async function watchValue<T>(
  look: EventLook<T>,
  options: WatchSettings<T>,
  { signal, send, end }: Watcher,
): Promise<void> {
  const { every, encode, until, onError } = options;
  let sent: string | undefined;
  while (!signal.aborted) {
    try {
      const value = await look({ signal });
      if (isAborted(signal)) {
        return;
      }
      const data = encode(value);
      if (data !== sent) {
        send(data);
        sent = data;
      }
      if (until?.(value) === true) {
        end();
        return;
      }
    } catch (error) {
      if (isAborted(signal)) {
        return;
      }
      if (onError === undefined) {
        throw error;
      }
      sent = undefined;
      onError(error);
    }
    await pause(every, signal);
  }
}

export function pauseOf(every: settings.Duration): number {
  const ms = settings.toMilliseconds(every, 'watch() every');
  if (ms <= 0 || !Number.isFinite(ms)) {
    throw new TypeError(`watch() needs an every above 0, not ${every}.`);
  }
  return ms;
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

async function pause(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await sleep(ms, undefined, { signal });
  } catch (error) {
    if (!signal.aborted) {
      throw error;
    }
  }
}
