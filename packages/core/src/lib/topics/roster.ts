import { isDeepStrictEqual } from 'node:util';

export interface Entry<T> {
  readonly entry: string;
  readonly key: string;
  readonly id: string;
  readonly value: T;
  readonly since: number;
  readonly changed: number;
}

/** Someone who is present. */
export interface PresenceMember<T> {
  readonly id: string;
  /** What the latest `join()` or `update()` for this id gave. */
  readonly value: T;
  /** When they first joined, in milliseconds since the epoch. */
  readonly since: number;
}

/** What subscribers of a presence get: everyone there, then each change. */
export type PresenceEvent<T> =
  | {
      readonly type: 'joined' | 'updated' | 'left';
      readonly key: string;
      readonly member: PresenceMember<T>;
    }
  | {
      readonly type: 'members';
      readonly key: string;
      readonly members: readonly PresenceMember<T>[];
    };

type Held<T> = Map<string, Entry<T>>;

export class Roster<T> {
  private readonly keys = new Map<string, Map<string, Held<T>>>();
  private readonly owned = new Map<string, Held<T>>();

  constructor(private readonly changed: (event: PresenceEvent<T>) => void) {}

  members(key: string): PresenceMember<T>[] {
    return [...(this.keys.get(key)?.values() ?? [])]
      .flatMap((held) => memberOf(held) ?? [])
      .sort(
        (a, b) => Math.sign(a.since - b.since) * 2 + (a.id < b.id ? -1 : 1),
      );
  }

  presentKeys(): string[] {
    return [...this.keys.keys()];
  }

  entriesOf(owner: string): Entry<T>[] {
    return [...(this.owned.get(owner)?.values() ?? [])];
  }

  set(owner: string, entry: Entry<T>): void {
    const ids = childOf(this.keys, entry.key);
    const held = childOf(ids, entry.id);
    this.announcing(entry, held, () => {
      held.set(entry.entry, entry);
      childOf(this.owned, owner).set(entry.entry, entry);
    });
  }

  remove(owner: string, name: string): void {
    const own = childOf(this.owned, owner);
    const entry = own.get(name);
    if (entry === undefined) {
      return;
    }
    const ids = childOf(this.keys, entry.key);
    const held = childOf(ids, entry.id);
    this.announcing(entry, held, () => {
      own.delete(name);
      held.delete(name);
      if (held.size === 0) {
        ids.delete(entry.id);
      }
      if (ids.size === 0) {
        this.keys.delete(entry.key);
      }
    });
  }

  replace(owner: string, entries: readonly Entry<T>[]): void {
    const kept = new Set(entries.map(({ entry }) => entry));
    for (const entry of entries) {
      this.set(owner, entry);
    }
    for (const { entry } of this.entriesOf(owner)) {
      if (!kept.has(entry)) {
        this.remove(owner, entry);
      }
    }
    if (entries.length === 0) {
      this.owned.delete(owner);
    }
  }

  private announcing(
    { key }: Entry<T>,
    held: Held<T>,
    change: () => void,
  ): void {
    const before = memberOf(held);
    change();
    const after = memberOf(held);
    if (after === undefined) {
      if (before !== undefined) {
        this.changed({ type: 'left', key, member: before });
      }
    } else if (before === undefined) {
      this.changed({ type: 'joined', key, member: after });
    } else if (!isDeepStrictEqual(before.value, after.value)) {
      this.changed({ type: 'updated', key, member: after });
    }
  }
}

function memberOf<T>(held: Held<T>): PresenceMember<T> | undefined {
  const entries = [...held.values()].sort(
    (a, b) =>
      Math.sign(b.changed - a.changed) * 2 + (a.entry < b.entry ? -1 : 1),
  );
  const latest = entries.at(0);
  return (
    latest && {
      id: latest.id,
      value: latest.value,
      since: Math.min(...entries.map(({ since }) => since)),
    }
  );
}

function childOf<K, C>(
  parent: Map<string, Map<K, C>>,
  name: string,
): Map<K, C> {
  let child = parent.get(name);
  if (child === undefined) {
    child = new Map();
    parent.set(name, child);
  }
  return child;
}
