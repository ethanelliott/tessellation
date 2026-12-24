export interface ReceivedEvent {
  readonly event: string;
  readonly data: string;
}

export interface EventReaderState {
  lastEventId: string | undefined;
  onRetry: (milliseconds: number) => void;
}

/** Reads a `text/event-stream` body as the HTML standard says to. */
export async function* readEvents(
  body: ReadableStream<Uint8Array>,
  state: EventReaderState,
): AsyncGenerator<ReceivedEvent, void, undefined> {
  let event = '';
  let data: string[] = [];
  for await (const line of readLines(body)) {
    if (line === '') {
      if (data.length > 0) {
        yield {
          event: event === '' ? 'message' : event,
          data: data.join('\n'),
        };
      }
      event = '';
      data = [];
      continue;
    }
    const [field, value] = fieldOf(line);
    if (field === 'data') {
      data.push(value);
    } else if (field === 'event') {
      event = value;
    } else {
      updateState(state, field, value);
    }
  }
}

function updateState(
  state: EventReaderState,
  field: string,
  value: string,
): void {
  if (field === 'id' && !value.includes('\0')) {
    state.lastEventId = value;
  } else if (field === 'retry' && /^\d+$/.test(value)) {
    state.onRetry(Number(value));
  }
}

function fieldOf(line: string): [field: string, value: string] {
  const colon = line.indexOf(':');
  return colon === -1
    ? [line, '']
    : [line.slice(0, colon), line.slice(colon + 1).replace(/^ /, '')];
}

async function* readLines(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      rest += decoder.decode(value, { stream: true });
      const lines = rest.split(/\r\n|\n|\r(?!$)/);
      rest = lines.pop() ?? '';
      yield* lines;
    }
  } finally {
    await reader.cancel();
  }
}
