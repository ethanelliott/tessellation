import { inject } from '../di/inject.js';
import { Logger } from '../logging/logger.js';
import { randomHex } from '../tracing/ids.js';
import { type Entry, type PresenceEvent, Roster } from './roster.js';
import { TopicBroker } from './topic-backend.js';

type Message<T> = { readonly from: string } & (
  | { readonly kind: 'hello' | 'bye' }
  | { readonly kind: 'ask'; readonly to: string }
  | { readonly kind: 'beat'; readonly version: number }
  | {
      readonly kind: 'set';
      readonly version: number;
      readonly entry: Entry<T>;
    }
  | {
      readonly kind: 'remove';
      readonly version: number;
      readonly entry: string;
    }
  | {
      readonly kind: 'all';
      readonly version: number;
      readonly entries: readonly Entry<T>[];
    }
);

interface Peer {
  version: number;
  asked: boolean;
  seen: number;
}

const BEAT = 10_000;
const LOST_AFTER = 35_000;

export class SharedRoster<T> implements Disposable {
  readonly roster: Roster<T>;
  private readonly self = randomHex(8);
  private readonly peers = new Map<string, Peer>();
  private readonly log = inject(Logger).child('presence');
  private readonly forward: ((message: string) => void) | undefined;
  private readonly timer: NodeJS.Timeout | undefined;
  private readonly leaving = new Set<NodeJS.Timeout>();
  private version = 0;

  constructor(
    private readonly name: string,
    private readonly grace: number,
    changed: (event: PresenceEvent<T>) => void,
  ) {
    this.roster = new Roster(changed);
    this.forward = inject(TopicBroker).join(`presence:${name}`, (message) => {
      this.received(message);
    });
    if (this.forward !== undefined) {
      this.timer = setInterval(() => {
        this.beat();
      }, BEAT).unref();
      this.send({ kind: 'hello', from: this.self });
    }
  }

  set(entry: Entry<T>): void {
    this.version += 1;
    const { version } = this;
    this.roster.set(this.self, entry);
    this.send({ kind: 'set', from: this.self, version, entry });
  }

  remove(entry: string): void {
    this.afterGrace(() => {
      this.version += 1;
      const { version } = this;
      this.roster.remove(this.self, entry);
      this.send({ kind: 'remove', from: this.self, version, entry });
    });
  }

  [Symbol.dispose](): void {
    clearInterval(this.timer);
    for (const timer of this.leaving) {
      clearTimeout(timer);
    }
    this.send({ kind: 'bye', from: this.self });
  }

  private afterGrace(work: () => void): void {
    if (this.grace === 0) {
      work();
      return;
    }
    const timer = setTimeout(() => {
      this.leaving.delete(timer);
      work();
    }, this.grace).unref();
    this.leaving.add(timer);
  }

  private beat(): void {
    this.send({ kind: 'beat', from: this.self, version: this.version });
    const now = performance.now();
    for (const [name, peer] of this.peers) {
      if (now - peer.seen > LOST_AFTER) {
        this.forget(name);
      }
    }
  }

  private forget(peer: string): void {
    this.peers.delete(peer);
    this.roster.replace(peer, []);
  }

  private send(message: Message<T>): void {
    this.forward?.(JSON.stringify(message));
  }

  private received(text: string): void {
    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- only other instances of this class send on this channel.
      this.handle(JSON.parse(text) as Message<T>);
    } catch (error) {
      this.log.error('Could not read a presence message', {
        presence: this.name,
        err: error,
      });
    }
  }

  private handle(message: Message<T>): void {
    switch (message.kind) {
      case 'hello':
        this.sendAll();
        return;
      case 'ask':
        if (message.to === this.self) {
          this.sendAll();
        }
        return;
      case 'bye':
        this.peers.delete(message.from);
        this.afterGrace(() => {
          this.roster.replace(message.from, []);
        });
        return;
      default:
        this.follow(message, this.peer(message.from));
    }
  }

  private follow(
    message: Extract<Message<T>, { readonly version: number }>,
    peer: Peer,
  ): void {
    if (message.kind === 'all') {
      peer.asked = false;
      if (message.version !== peer.version) {
        peer.version = message.version;
        this.roster.replace(message.from, message.entries);
      }
      return;
    }
    if (message.kind === 'beat') {
      peer.asked = false;
    }
    if (message.version !== peer.version + (message.kind === 'beat' ? 0 : 1)) {
      this.ask(message.from, peer);
      return;
    }
    peer.version = message.version;
    if (message.kind === 'set') {
      this.roster.set(message.from, message.entry);
    } else if (message.kind === 'remove') {
      this.roster.remove(message.from, message.entry);
    }
  }

  private ask(name: string, peer: Peer): void {
    if (!peer.asked) {
      peer.asked = true;
      this.send({ kind: 'ask', from: this.self, to: name });
    }
  }

  private sendAll(): void {
    this.send({
      kind: 'all',
      from: this.self,
      version: this.version,
      entries: this.roster.entriesOf(this.self),
    });
  }

  private peer(name: string): Peer {
    let peer = this.peers.get(name);
    if (peer === undefined) {
      peer = { version: 0, asked: false, seen: 0 };
      this.peers.set(name, peer);
    }
    peer.seen = performance.now();
    return peer;
  }
}
