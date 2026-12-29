import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { keepClient } from '../context/client-context.js';
import { inject } from '../di/inject.js';
import { InjectionToken } from '../di/token.js';
import { Logger } from '../logging/logger.js';
import { randomHex } from '../tracing/ids.js';
import { duringDelivery } from './per-delivery.js';
import type { PresenceEvent, PresenceMember } from './roster.js';
import { SharedRoster } from './shared-roster.js';
import type { SubscribeOptions, TopicListener } from './topic.js';

export interface PresenceOptions {
  /**
   * How long someone stays after they leave, such as `5s`, so that reloading
   * a page or a dropped connection does not show as leaving and joining
   * again. Defaults to 0.
   */
  grace?: Duration;
}

/** Who joins, and where. */
export interface PresenceJoin<T> {
  /** Where they are, such as a room or a document. */
  readonly key: string;
  /** Who they are. Someone who joins twice, such as in two tabs, counts once and is there until both have left. */
  readonly id: string;
  /** What others see of them, such as a name. Any JSON value. */
  readonly value: T;
}

/** One `join()`, until it leaves. */
export interface PresenceEntry<T> {
  /** Changes what others see. */
  update: (value: T) => void;
  leave: () => void;
}

const ALL = Symbol('all');

/**
 * Keeps track of who is where: in a chat room, on a page, editing a document.
 * With a shared `topics.backend` it covers every instance, and those on an
 * instance that crashes are gone after 45 seconds at most. Create one with
 * `definePresence()`.
 */
export class Presence<T> implements Disposable {
  private readonly listeners = new Map<
    string | typeof ALL,
    Set<TopicListener<PresenceEvent<T>>>
  >();
  private readonly log = inject(Logger).child('presence');
  private readonly shared: SharedRoster<T>;

  constructor(
    readonly name: string,
    { grace = 0 }: PresenceOptions = {},
  ) {
    this.shared = new SharedRoster(
      name,
      toMilliseconds(grace, 'definePresence() grace'),
      (event) => {
        this.announce(event);
      },
    );
  }

  /**
   * Adds someone, until the entry it returns leaves. On a WebSocket or an
   * event stream use its `join()`, which leaves when the connection closes.
   */
  join({ key, id, value }: PresenceJoin<T>): PresenceEntry<T> {
    const entry = randomHex(8);
    const since = Date.now();
    const state = { left: false, changed: since };
    this.shared.set({ entry, key, id, value, since, changed: since });
    return {
      update: (next) => {
        if (!state.left) {
          state.changed = Math.max(Date.now(), state.changed + 1);
          const { changed } = state;
          this.shared.set({ entry, key, id, value: next, since, changed });
        }
      },
      leave: () => {
        if (!state.left) {
          state.left = true;
          this.shared.remove(entry);
        }
      },
    };
  }

  /** Who is there, the first to join first. */
  members(key: string): PresenceMember<T>[] {
    return this.shared.roster.members(key);
  }

  /** The keys where anyone is. */
  keys(): string[] {
    return this.shared.roster.presentKeys();
  }

  /**
   * Calls `listener` with everyone there, in a `members` event, and then with
   * a `joined`, `updated` or `left` event for each change. Without a `key` it
   * does so for every key, and `replay: false` leaves out the `members`.
   * Returns a function that unsubscribes.
   *
   * ```ts
   * inject(RoomPresence).subscribe((event) => show(event), { key: 'lobby' });
   * ```
   */
  subscribe(
    listener: TopicListener<PresenceEvent<T>>,
    { key, replay = true }: SubscribeOptions<string> = {},
  ): () => void {
    const subscription = keepClient(listener);
    const at = key ?? ALL;
    const listeners = this.listeners.get(at) ?? new Set();
    this.listeners.set(at, listeners.add(subscription));
    if (replay) {
      for (const shown of key === undefined ? this.keys() : [key]) {
        this.deliver([subscription], {
          type: 'members',
          key: shown,
          members: this.members(shown),
        });
      }
    }
    return () => {
      listeners.delete(subscription);
      if (listeners.size === 0 && this.listeners.get(at) === listeners) {
        this.listeners.delete(at);
      }
    };
  }

  [Symbol.dispose](): void {
    this.shared[Symbol.dispose]();
  }

  private announce(event: PresenceEvent<T>): void {
    this.deliver(
      [
        ...(this.listeners.get(ALL) ?? []),
        ...(this.listeners.get(event.key) ?? []),
      ],
      event,
    );
  }

  private deliver(
    listeners: readonly TopicListener<PresenceEvent<T>>[],
    event: PresenceEvent<T>,
  ): void {
    duringDelivery(() => {
      for (const listener of listeners) {
        this.call(listener, event);
      }
    });
  }

  private call(
    listener: TopicListener<PresenceEvent<T>>,
    event: PresenceEvent<T>,
  ): void {
    const failed = (error: unknown): void => {
      this.log.error('A presence subscriber failed', {
        presence: this.name,
        err: error,
      });
    };
    try {
      const result = listener(event);
      if (result instanceof Promise) {
        result.catch(failed);
      }
    } catch (error) {
      failed(error);
    }
  }
}

/**
 * Defines a presence: who is where, on every instance that shares a
 * `topics.backend`. Inject it to join and to follow who comes and goes.
 *
 * ```ts
 * export const RoomPresence = definePresence<{ name: string }>('rooms', {
 *   grace: '5s',
 * });
 *
 * const entry = inject(RoomPresence).join({ key: 'lobby', id: user.id, value: { name } });
 * inject(RoomPresence).members('lobby');
 * entry.leave();
 * ```
 */
export function definePresence<T>(
  name: string,
  options: PresenceOptions = {},
): InjectionToken<Presence<T>> {
  if (!/^[A-Za-z][\w.-]*$/.test(name)) {
    throw new Error(
      `Invalid presence name "${name}". Use letters, digits, "_", "." and "-", starting with a letter.`,
    );
  }
  return new InjectionToken(`Presence(${name})`, {
    factory: () => new Presence<T>(name, options),
  });
}
