import { keepClient } from '../context/client-context.js';
import { inject } from '../di/inject.js';
import { InjectionToken } from '../di/token.js';
import { Logger } from '../logging/logger.js';
import type { Counter, Gauge } from '../metrics/metrics.js';
import { MetricsRegistry } from '../metrics/registry.js';
import { duringDelivery } from './per-delivery.js';
import { TopicBroker } from './topic-backend.js';

/** Receives the values published to a topic. A listener that throws is logged and the others still run. */
export type TopicListener<T> = (value: T) => unknown;

export interface TopicOptions<T, K> {
  /** Keep the latest value, per key, and give it to each new subscriber. */
  replay?: boolean;
  /** The key of a value. Subscribers can listen to one key, such as one device or one user. */
  key?: (value: T) => K;
  /** Turns a value into text for a shared `topics.backend`. Defaults to `JSON.stringify`. */
  encode?: (value: T) => string;
  /** Turns text from a shared `topics.backend` back into a value. Defaults to `JSON.parse`. */
  decode?: (text: string) => T;
}

export interface SubscribeOptions<K> {
  /** Only values with this key. */
  key?: K;
  /** Start with the retained value or values. Defaults to the topic's `replay`. */
  replay?: boolean;
}

/** What a socket or an event stream can subscribe to: a topic, or a presence. */
export interface TopicSource<T, K> {
  subscribe: (
    listener: TopicListener<T>,
    options?: SubscribeOptions<K>,
  ) => () => void;
}

export interface WatchOptions<K> extends SubscribeOptions<K> {
  /** Ends the iteration. */
  signal?: AbortSignal;
  /** Values a slow consumer may fall behind by. Past it, later values are dropped and the iteration throws `TopicOverflowError` once the buffered ones are consumed. Defaults to 1000. */
  buffer?: number;
}

/** A `watch()` consumer fell further behind than its buffer allows. */
export class TopicOverflowError extends Error {
  override readonly name = 'TopicOverflowError';

  constructor(
    readonly topic: string,
    readonly buffer: number,
  ) {
    super(
      `A consumer of topic "${topic}" fell more than ${buffer} values behind.`,
    );
  }
}

const ALL = Symbol('all');

function keyOrAll<K>(key: K | typeof ALL = ALL): K | typeof ALL {
  return key;
}

interface Slot<T> {
  readonly value: T;
}

/**
 * Publishes values to subscribers as they happen: live state for
 * server-sent events and WebSockets, or changes one service makes that
 * another reacts to. Subscribers in this process get each value
 * synchronously, in subscription order. With a shared `topics.backend`
 * such as `redis`, subscribers on other instances get it too, encoded as
 * JSON unless the topic says otherwise. Create topics with `defineTopic()`.
 */
export class Topic<T, K = never> {
  private readonly listeners = new Map<K | typeof ALL, Set<TopicListener<T>>>();
  private readonly retained = new Map<K | typeof ALL, Slot<T>>();
  private readonly log = inject(Logger).child('topics');
  private readonly subscribers: Gauge;
  private readonly published: Counter;
  private count = 0;
  private readonly forward: ((message: string) => void) | undefined;

  constructor(
    readonly name: string,
    private readonly options: TopicOptions<T, K> = {},
    reach: 'shared' | 'local' = 'shared',
  ) {
    this.forward =
      reach === 'local'
        ? undefined
        : inject(TopicBroker).join(name, (message) => this.received(message));
    const metrics = inject(MetricsRegistry);
    this.subscribers = metrics.gauge(
      'topic_subscribers',
      'Subscribers to a topic in this process.',
      { labels: ['topic'] },
    );
    this.published = metrics.counter(
      'topic_messages_total',
      'Values published to a topic in this process.',
      { labels: ['topic'] },
    );
    this.subscribers.set(0, { topic: name });
  }

  /** Whether it keeps the latest value and gives it to new subscribers. */
  get replays(): boolean {
    return this.options.replay === true;
  }

  /** Subscribers now listening. */
  get subscriberCount(): number {
    return this.count;
  }

  /**
   * Delivers a value to every subscriber of it, and to the other instances
   * through a shared `topics.backend`. Returns how many subscribers there
   * were in this process.
   */
  publish(value: T): number {
    const delivered = this.publishHere(value, this.keyOf(value));
    if (this.forward !== undefined) {
      this.forwardValue(this.forward, value);
    }
    return delivered;
  }

  protected publishHere(value: T, key: K | undefined): number {
    this.published.inc({ topic: this.name });
    return this.deliverHere(value, keyOrAll(key));
  }

  private deliverHere(
    value: T,
    key: K | typeof ALL = keyOrAll(this.keyOf(value)),
  ): number {
    if (this.options.replay === true) {
      this.retained.set(key, { value });
    }
    const listeners = [
      ...(this.listeners.get(ALL) ?? []),
      ...(key === ALL ? [] : (this.listeners.get(key) ?? [])),
    ];
    duringDelivery(() => {
      for (const listener of listeners) {
        this.deliver(listener, value);
      }
    });
    return listeners.length;
  }

  /**
   * Calls `listener` with each value published from now on, after the
   * retained ones if the topic replays. Returns a function that unsubscribes.
   *
   * ```ts
   * r.get('/rides/:id/state', {
   *   handler: ({ params }) =>
   *     sse((events) =>
   *       inject(RideState).subscribe((state) => events.send({ data: state }), {
   *         key: params.id,
   *       }),
   *     ),
   * });
   * ```
   */
  subscribe(
    listener: TopicListener<T>,
    options: SubscribeOptions<K> = {},
  ): () => void {
    const { key = ALL } = options;
    let listeners = this.listeners.get(key);
    if (listeners === undefined) {
      listeners = new Set();
      this.listeners.set(key, listeners);
    }
    const subscription = keepClient(listener);
    listeners.add(subscription);
    this.changeCount(1);

    if (options.replay ?? this.options.replay === true) {
      for (const value of this.latestFor(key)) {
        duringDelivery(() => this.deliver(subscription, value));
      }
    }

    let subscribed = true;
    return () => {
      if (!subscribed) {
        return;
      }
      subscribed = false;
      listeners.delete(subscription);
      if (listeners.size === 0 && this.listeners.get(key) === listeners) {
        this.listeners.delete(key);
      }
      this.changeCount(-1);
    };
  }

  /**
   * The values published from now on, as an async iterable that ends when
   * `signal` aborts or the loop exits.
   *
   * ```ts
   * for await (const reading of inject(Readings).watch({ key, signal })) {
   *   await store.save(reading);
   * }
   * ```
   */
  async *watch(options: WatchOptions<K> = {}): AsyncGenerator<T, void> {
    const { signal, buffer = 1000, ...subscribeOptions } = options;
    if (!Number.isInteger(buffer) || buffer < 1) {
      throw new TypeError(
        `Topic "${this.name}" needs a watch buffer of at least 1, not ${buffer}.`,
      );
    }
    const queue: Slot<T>[] = [];
    const state = { overflowed: false };
    let wake: (() => void) | undefined;
    const notify = (): void => {
      wake?.();
    };
    const unsubscribe = this.subscribe((value) => {
      if (queue.length >= buffer) {
        state.overflowed = true;
      } else {
        queue.push({ value });
      }
      notify();
    }, subscribeOptions);
    signal?.addEventListener('abort', notify, { once: true });

    try {
      for (;;) {
        const next = queue.shift();
        if (next !== undefined) {
          yield next.value;
          continue;
        }
        if (state.overflowed) {
          throw new TopicOverflowError(this.name, buffer);
        }
        if (signal?.aborted === true) {
          return;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    } finally {
      unsubscribe();
      signal?.removeEventListener('abort', notify);
    }
  }

  /** The retained value for a key, or of a topic without keys. */
  latest(...[key]: [K] extends [never] ? [] : [key: K]): T | undefined {
    return this.retained.get(keyOrAll(key))?.value;
  }

  protected forgetAll(): void {
    this.retained.clear();
  }

  /** Drops the retained value for a key, or every retained value. */
  forget(...[key]: [K] extends [never] ? [] : [key?: K]): void {
    if (key === undefined) {
      this.retained.clear();
    } else {
      this.retained.delete(key);
    }
  }

  private forwardValue(forward: (message: string) => void, value: T): void {
    try {
      forward(this.options.encode?.(value) ?? JSON.stringify(value));
    } catch (error) {
      this.log.error('Could not encode a topic value for other instances', {
        topic: this.name,
        err: error,
      });
    }
  }

  private received(message: string): void {
    let value: T;
    try {
      value = this.decode(message);
    } catch (error) {
      this.log.error('Could not decode a topic value from another instance', {
        topic: this.name,
        err: error,
      });
      return;
    }
    this.deliverHere(value);
  }

  private decode(message: string): T {
    if (this.options.decode !== undefined) {
      return this.options.decode(message);
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- messages on a topic's channel are its own values, JSON-encoded by publish().
    return JSON.parse(message) as T;
  }

  /** The key of a value. `undefined` if the topic has no keys. */
  keyOf(value: T): K | undefined {
    return this.options.key?.(value);
  }

  private latestFor(key: K | typeof ALL): T[] {
    const slots =
      key === ALL ? [...this.retained.values()] : [this.retained.get(key)];
    return slots.flatMap((slot) => (slot === undefined ? [] : [slot.value]));
  }

  private changeCount(change: number): void {
    this.count += change;
    this.subscribers.set(this.count, { topic: this.name });
  }

  private deliver(listener: TopicListener<T>, value: T): void {
    try {
      const result = listener(value);
      if (result instanceof Promise) {
        result.catch((error: unknown) => {
          this.failed(error);
        });
      }
    } catch (error) {
      this.failed(error);
    }
  }

  private failed(error: unknown): void {
    this.log.error('A topic subscriber failed', {
      topic: this.name,
      err: error,
    });
  }
}

/**
 * Defines a topic. Inject it to publish and subscribe; every injection in
 * the application shares one topic. Delivery stays within the process
 * unless `topics.backend` names a shared backend such as `redis`.
 *
 * ```ts
 * export const RideState = defineTopic<Ride, string>('ride-state', {
 *   replay: true,
 *   key: (ride) => ride.riderId,
 * });
 *
 * inject(RideState).publish(ride);
 * ```
 */
export function defineTopic<T, K = never>(
  name: string,
  options: TopicOptions<T, K> = {},
): InjectionToken<Topic<T, K>> {
  if (!/^[A-Za-z][\w.-]*$/.test(name)) {
    throw new Error(
      `Invalid topic name "${name}". Use letters, digits, "_", "." and "-", starting with a letter.`,
    );
  }
  return new InjectionToken(`Topic(${name})`, {
    factory: () => new Topic(name, options),
  });
}
