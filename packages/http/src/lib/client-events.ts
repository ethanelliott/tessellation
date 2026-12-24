import { HttpClientError } from './client-error.js';
import { type EventReaderState, readEvents } from './event-reader.js';
import { Backoff, type ReconnectOptions } from './reconnect.js';

export interface EventsOptions {
  /** Whether to connect again when the connection drops, and how soon. Defaults to true. */
  reconnect?: boolean | ReconnectOptions;
  /** The `id` of the last event already seen, for a server that can send those after it. */
  lastEventId?: string;
  /** Ends the stream when aborted. */
  signal?: AbortSignal;
}

/** An event with its data still as text, and the last `id` the server sent. */
interface AnyEvent {
  readonly event: string;
  readonly data: unknown;
  readonly id: string | undefined;
}

type Exchange = (
  headers: Record<string, string>,
) => Promise<() => Promise<Response>>;

const TEMPORARY: ReadonlySet<number> = new Set([408, 429, 500, 502, 503, 504]);

export async function* clientEvents(
  prepare: Exchange,
  { reconnect = true, lastEventId, signal }: EventsOptions,
): AsyncGenerator<AnyEvent, void, undefined> {
  const backoff = new Backoff(typeof reconnect === 'object' ? reconnect : {});
  const state: EventReaderState = {
    lastEventId,
    onRetry: (delay) => backoff.startFrom(delay),
  };
  while (!isAborted(signal)) {
    const send = await prepare(requestHeaders(state.lastEventId));
    try {
      const response = await send();
      if (response.status === 204) {
        return;
      }
      backoff.connected();
      yield* received(response, state, backoff);
    } catch (error) {
      if (isAborted(signal)) {
        return;
      }
      if (reconnect === false || !isTemporary(error)) {
        throw error;
      }
    }
    if (reconnect === false) {
      return;
    }
    await pause(backoff.next(), signal);
  }
}

async function* received(
  response: Response,
  state: EventReaderState,
  backoff: Backoff,
): AsyncGenerator<AnyEvent, void, undefined> {
  const type = response.headers.get('content-type') ?? '';
  if (response.body === null || !type.startsWith('text/event-stream')) {
    await response.body?.cancel();
    throw new Error(`${response.url} answered ${type}, not an event stream.`);
  }
  for await (const { event, data } of readEvents(response.body, state)) {
    backoff.received();
    yield { event, data: JSON.parse(data), id: state.lastEventId };
  }
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function requestHeaders(
  lastEventId: string | undefined,
): Record<string, string> {
  return {
    accept: 'text/event-stream',
    ...(lastEventId === undefined || lastEventId === ''
      ? {}
      : { 'last-event-id': lastEventId }),
  };
}

function isTemporary(error: unknown): boolean {
  return error instanceof HttpClientError
    ? TEMPORARY.has(error.status)
    : error instanceof TypeError;
}

function pause(
  milliseconds: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal?.addEventListener('abort', finish, { once: true });
    if (signal?.aborted === true) {
      finish();
    }
  });
}
