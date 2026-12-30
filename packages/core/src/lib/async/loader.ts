import { untilAborted } from '../util/timing.js';
import { currentSignal, uninterruptible } from './interruptible.js';

/** Options of a `Loader`. */
export interface LoaderOptions {
  /** The most keys to load in one call. Defaults to 1000. */
  maxBatch?: number;
}

interface Batch<K, V> {
  readonly keys: Set<K>;
  readonly values: Promise<ReadonlyMap<K, V>>;
}

/**
 * Turns many lookups of one thing into one lookup of many: the keys that code
 * asks for in the same turn are loaded in a single call, and each only once.
 * What was loaded is kept, so make a loader for one request, in a provider of
 * a route group.
 *
 * ```ts
 * class UserLoader extends Loader<number, User> {
 *   constructor(db = inject(Database)) {
 *     super(async (ids) => {
 *       const found = await db.from(users).find({ where: { id: anyOf(ids) } });
 *       return new Map(found.map((user) => [user.id, user]));
 *     });
 *   }
 * }
 *
 * const author = await inject(UserLoader).load(post.authorId);
 * ```
 */
export class Loader<K, V> {
  private readonly loaded = new Map<K, Promise<V | undefined>>();
  private readonly maxBatch: number;
  private batch: Batch<K, V> | undefined;

  /** @param fetch Loads the keys given. Keys it leaves out of its map load as undefined. */
  constructor(
    private readonly fetch: (keys: K[]) => Promise<ReadonlyMap<K, V>>,
    { maxBatch = 1000 }: LoaderOptions = {},
  ) {
    if (!Number.isInteger(maxBatch) || maxBatch < 1) {
      throw new RangeError(
        `A Loader needs a maxBatch of 1 or more, not ${maxBatch}.`,
      );
    }
    this.maxBatch = maxBatch;
  }

  /** The value of `key`, or undefined if there is none. */
  load(key: K): Promise<V | undefined> {
    return untilAborted(() => this.sharedLoad(key), currentSignal());
  }

  /** Forgets what was loaded for `key`, or for all of them, such as after a write. */
  clear(key?: K): void {
    if (key === undefined) {
      this.loaded.clear();
    } else {
      this.loaded.delete(key);
    }
  }

  private sharedLoad(key: K): Promise<V | undefined> {
    const existing = this.loaded.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const loading = this.add(key).then(
      (values) => values.get(key),
      (error: unknown) => {
        this.loaded.delete(key);
        throw error;
      },
    );
    this.loaded.set(key, loading);
    return loading;
  }

  private add(key: K): Promise<ReadonlyMap<K, V>> {
    if (this.batch === undefined || this.batch.keys.size >= this.maxBatch) {
      this.batch = uninterruptible(() => this.newBatch());
    }
    this.batch.keys.add(key);
    return this.batch.values;
  }

  private newBatch(): Batch<K, V> {
    const keys = new Set<K>();
    const values = new Promise<void>((resolve) => {
      queueMicrotask(() => process.nextTick(resolve));
    }).then(() => {
      if (this.batch === batch) {
        this.batch = undefined;
      }
      return this.fetch([...keys]);
    });
    const batch = { keys, values };
    return batch;
  }
}
