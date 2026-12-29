import type {
  InferSchemaOutput,
  StandardSchemaV1,
  TopicSource,
} from '@tessellation/core';

import type { ServerSentEvent } from './event-encoding.js';
import type { EventLook, EventWatchOptions } from './event-watch.js';
import { serializerOf } from './message-codec.js';
import type { Reply } from './reply.js';
import type { Serializer } from './serializer.js';
import {
  type EventSink,
  type EventSubscribeOptions,
  sse,
  type SseOptions,
  type StreamCleanup,
} from './streaming.js';

/** The events of an `r.events()` route: a schema for the data of each type. */
export type EventSchemas = Readonly<Record<string, StandardSchemaV1>>;

type EventName<E> = keyof E & string;
type DataOf<E, K extends keyof E> = E[K] extends StandardSchemaV1
  ? InferSchemaOutput<E[K]>
  : never;

/** One event of an `r.events()` route. */
export type TypedEvent<E extends EventSchemas> = {
  [K in EventName<E>]: {
    readonly event: K;
    readonly data: DataOf<E, K>;
  } & Pick<ServerSentEvent, 'id' | 'retry'>;
}[EventName<E>];

/** Sends the events an `r.events()` route declares. */
export interface TypedEventSink<E extends EventSchemas> extends Pick<
  EventSink,
  'close' | 'join' | 'signal'
> {
  /** Queues an event. Returns false if the stream has ended. */
  send: (event: TypedEvent<E>) => boolean;
  /**
   * Sends the values published to `topic` from now on as `event`s, until the
   * stream ends or the returned function is called. Each value is encoded
   * once however many streams it goes to.
   */
  subscribe: <K extends EventName<E>, T extends DataOf<E, K>, Key>(
    topic: TopicSource<T, Key>,
    options: Omit<EventSubscribeOptions<T, Key>, 'encode' | 'event'> & {
      readonly event: K;
    },
  ) => () => void;
  /**
   * Sends what `look` returns as `event`s, now and whenever its JSON has
   * changed, until the stream ends or the returned function is called. For
   * values that nothing publishes when they change.
   */
  watch: <K extends EventName<E>>(
    look: EventLook<DataOf<E, K>>,
    options: Omit<EventWatchOptions<DataOf<E, K>>, 'encode' | 'event'> & {
      readonly event: K;
    },
  ) => () => void;
}

function typedSinks<E extends EventSchemas>(
  schemas: E,
): (events: EventSink) => TypedEventSink<E> {
  const serializers = new Map(
    Object.entries(schemas).map(([event, schema]) => [
      event,
      serializerOf(schema),
    ]),
  );
  const serializer = (event: string): Serializer => {
    const found = serializers.get(event);
    if (found === undefined) {
      throw new TypeError(`The route declares no ${event} event.`);
    }
    return found;
  };
  return (events) => ({
    signal: events.signal,
    close: () => events.close(),
    join: (presence, member) => events.join(presence, member),
    send: ({ event, data, ...rest }) =>
      events.send({ ...rest, event, data: serializer(event)(data) }),
    subscribe: (topic, options) =>
      events.subscribe(topic, {
        ...options,
        encode: serializer(options.event),
      }),
    watch: (look, options) =>
      events.watch(look, { ...options, encode: serializer(options.event) }),
  });
}

interface EventRoute<E extends EventSchemas, Context> extends SseOptions {
  readonly events: E;
  readonly open: (events: TypedEventSink<E>, context: Context) => StreamCleanup;
}

export function eventRoute<E extends EventSchemas, Context>(
  options: EventRoute<E, Context>,
): object {
  const { open, heartbeat, retry, maxQueue, compress, headers, ...rest } =
    options;
  const typed = typedSinks(options.events);
  const stream = { heartbeat, retry, maxQueue, compress, headers };
  return {
    ...rest,
    handler: (context: Context): Reply =>
      sse((events) => open(typed(events), context), stream),
  };
}
