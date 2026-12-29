import { AsyncLocalStorage } from 'node:async_hooks';

import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { inject, runInInjectionContext } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import { InjectionToken } from '../di/token.js';
import { Logger } from '../logging/logger.js';
import { Latest } from './latest.js';
import {
  type SubscribeOptions,
  Topic,
  type TopicListener,
  type TopicSource,
} from './topic.js';

type SourceToken = InjectionToken<TopicSource<unknown, never>>;

type ValueOf<S> =
  S extends InjectionToken<TopicSource<infer T, never>> ? T : never;

type KeyOf<S> =
  S extends InjectionToken<TopicSource<ValueOf<S>, infer K>> ? K : never;

type WithoutKey<S> = [KeyOf<S>] extends [never]
  ? S
  : 'Only a single source can have keys';

type SourcesOf<S extends readonly SourceToken[]> = S extends readonly [unknown]
  ? S
  : { [I in keyof S]: WithoutKey<S[I]> };

type SourceKey<S extends readonly SourceToken[]> = S extends readonly [infer O]
  ? KeyOf<O>
  : never;

export interface DeriveOptions<S extends readonly SourceToken[], T, K> {
  /**
   * Makes a value from the latest one of each source, whenever one of them
   * has a new one and all have had one. Nothing is published for `undefined`.
   */
  value: (...latest: { [I in keyof S]: ValueOf<S[I]> }) => T | undefined;
  /**
   * Publishes at most this often, such as `250ms`, for each key. The first
   * value goes out at once, and after that the latest.
   */
  every?: Duration;
  /** The key of a value, as in `defineTopic()`. Defaults to the key that a single source has for the value it is made from. */
  key?: (value: T) => K;
  /** Keep the latest value, per key, and give it to each new subscriber. Defaults to true if every source does so. */
  replay?: boolean;
}

interface Derivation<T> {
  readonly value: (...latest: unknown[]) => T | undefined;
  readonly every?: Duration | undefined;
  readonly key?: ((value: T) => unknown) | undefined;
  readonly replay?: boolean | undefined;
}

/** A topic that follows others. It has no `publish()`. */
export type DerivedTopic<T, K = never> = Omit<
  Topic<T, K>,
  'publish' | 'forget'
>;

type RunInContext = <A extends unknown[], R>(
  fn: (...args: A) => R,
  ...args: A
) => R;

const NOTHING = Symbol('nothing');

const outsideAnyRequest = AsyncLocalStorage.snapshot();

class FollowingTopic<T> extends Topic<T, unknown> implements Disposable {
  private readonly inApplication = applicationContext(inject(Injector));
  private readonly errors = inject(Logger).child('topics');
  private readonly pending: Latest<unknown, T> | undefined;
  private readonly following: (() => void)[] = [];

  constructor(
    name: string,
    private readonly sources: readonly TopicSource<unknown, never>[],
    private readonly derive: Derivation<T>,
  ) {
    super(
      name,
      {
        replay: derive.replay ?? sources.every(replays),
        ...(derive.key === undefined ? {} : { key: derive.key }),
      },
      'local',
    );
    if (derive.every !== undefined) {
      this.pending = new Latest(
        toMilliseconds(derive.every, 'deriveTopic() every'),
        (value, key) => this.publishHere(value, key),
      );
    }
  }

  override subscribe(
    listener: TopicListener<T>,
    options: SubscribeOptions<unknown> = {},
  ): () => void {
    if (options.replay === false) {
      this.follow();
    }
    const stop = super.subscribe(listener, options);
    this.follow();
    return () => {
      stop();
      if (this.subscriberCount === 0) {
        this[Symbol.dispose]();
      }
    };
  }

  [Symbol.dispose](): void {
    for (const stop of this.following.splice(0)) {
      stop();
    }
    this.pending?.clear();
    this.forgetAll();
  }

  private follow(): void {
    if (this.following.length > 0) {
      return;
    }
    const latest: unknown[] = this.sources.map(() => NOTHING);
    let missing = latest.length;
    this.inApplication(() => {
      for (const [index, source] of this.sources.entries()) {
        const receive = (value: unknown): void => {
          missing -= latest[index] === NOTHING ? 1 : 0;
          latest[index] = value;
          if (missing === 0) {
            this.update(latest, source);
          }
        };
        this.following.push(
          source.subscribe((value) => {
            this.inApplication(receive, value);
          }),
        );
      }
    });
  }

  private update(
    latest: readonly unknown[],
    source: TopicSource<unknown, never>,
  ): void {
    try {
      const value = this.make(latest);
      if (value !== undefined) {
        this.offer(value, this.keyFor(value, latest, source));
      }
    } catch (error) {
      this.notMade(error);
    }
  }

  private make(latest: readonly unknown[]): T | undefined {
    const value = this.derive.value(...latest);
    if (value instanceof Promise) {
      value.catch((error: unknown) => {
        this.notMade(error);
      });
      throw new TypeError(
        `value() of the derived topic "${this.name}" must return a value, not a promise.`,
      );
    }
    return value;
  }

  private keyFor(
    value: T,
    latest: readonly unknown[],
    source: TopicSource<unknown, never>,
  ): unknown {
    if (this.derive.key !== undefined) {
      return this.derive.key(value);
    }
    return source instanceof Topic && latest.length === 1
      ? source.keyOf(latest[0])
      : undefined;
  }

  private offer(value: T, key: unknown): void {
    if (this.pending === undefined) {
      this.publishHere(value, key);
    } else {
      this.pending.offer(key, value);
    }
  }

  private notMade(error: unknown): void {
    this.errors.error('A derived topic could not make its value', {
      topic: this.name,
      err: error,
    });
  }
}

function applicationContext(injector: Injector): RunInContext {
  return outsideAnyRequest(() =>
    runInInjectionContext(injector, () => AsyncLocalStorage.snapshot()),
  );
}

function replays(source: TopicSource<unknown, never>): boolean {
  return source instanceof Topic && source.replays;
}

/**
 * Defines a topic whose values are made from those of others: some of them,
 * changed, combined, or less often. It follows its sources only while it has
 * subscribers, and makes each value once however many there are.
 *
 * ```ts
 * export const Quotes = deriveTopic('quotes', [Prices, Rates], {
 *   value: (price, rate) =>
 *     price.change === 0 ? undefined : { total: price.amount * rate },
 *   every: '250ms',
 * });
 *
 * sse((events) => events.subscribe(inject(Quotes), { event: 'quote' }));
 * ```
 *
 * `value()` runs outside any request, so `principal()` throws in it. With a
 * shared `topics.backend`, each instance makes its own values.
 */
export function deriveTopic<
  const S extends readonly SourceToken[],
  T,
  K = SourceKey<S>,
>(
  name: string,
  sources: S & SourcesOf<S>,
  options: DeriveOptions<S, T, K>,
): InjectionToken<DerivedTopic<T, K>>;
export function deriveTopic<T>(
  name: string,
  sources: readonly SourceToken[],
  options: Derivation<T>,
): InjectionToken<DerivedTopic<T, unknown>> {
  return new InjectionToken(`Topic(${name})`, {
    factory: () =>
      new FollowingTopic(
        name,
        sources.map((source) => inject(source)),
        options,
      ),
  });
}
