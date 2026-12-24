import { hash } from 'node:crypto';

import { inject, Logger, type Provider } from '@tessellation/core';
import {
  provideTopicBackend,
  type TopicBackend,
} from '@tessellation/core/integration';

import { Batcher } from './batcher.js';
import { Database, type DatabaseDefinition } from './definition.js';
import { type Listener, Listeners, type Notification } from './listener.js';

export interface TopicsOptions {
  /** The database that carries the messages. Defaults to `Database`. */
  database?: DatabaseDefinition;
  /** Starts the name of every channel. Applications that share a database and a prefix share topics. Defaults to `topics`. */
  prefix?: string;
}

/**
 * The `postgres` topic backend: with `topics.backend: postgres`, the values
 * published to a topic reach the subscribers on every instance, through
 * `LISTEN` and `NOTIFY`. Needs `provideDatabase()`, and one connection more
 * than the pool's.
 */
export function provideTopics(options: TopicsOptions = {}): Provider {
  return provideTopicBackend(
    'postgres',
    () =>
      new PostgresTopicBackend(
        inject(Listeners).for(
          options.database ?? Database,
          inject(options.database ?? Database).pool.options,
        ),
        options.prefix ?? 'topics',
      ),
  );
}

const LONGEST_CHANNEL = 63;
const LONGEST_PART = 2600;
const HEADER = /^\w+\/(\d+)\/(\d+):/;

class PostgresTopicBackend implements TopicBackend {
  private readonly log = inject(Logger).child('topics');
  private readonly batcher = new Batcher<Notification[]>((messages) =>
    this.listener.notify(messages.flat()),
  );
  private published = 0;

  constructor(
    private readonly listener: Listener,
    private readonly prefix: string,
  ) {}

  publish(topic: string, message: string): void {
    const channel = this.channel(topic);
    this.published += 1;
    const id = this.published.toString(36);
    const parts = split(message);
    this.batcher
      .add(
        parts.map((part, index) => ({
          channel,
          payload: `${id}/${index}/${parts.length}:${part}`,
        })),
      )
      .catch((error: unknown) => {
        this.log.warn('Could not publish a topic message', {
          topic,
          err: error,
        });
      });
  }

  subscribe(topic: string, receive: (message: string) => void): () => void {
    return this.listener.subscribe({
      channel: this.channel(topic),
      receive: joined(receive),
    });
  }

  async close(): Promise<void> {
    await this.batcher.settled();
  }

  private channel(topic: string): string {
    const name = `${this.prefix}:${topic}`;
    return Buffer.byteLength(name) <= LONGEST_CHANNEL
      ? name
      : hash('sha256', name).slice(0, LONGEST_CHANNEL);
  }
}

function split(message: string): string[] {
  const parts: string[] = [];
  let start = 0;
  do {
    let end = start + LONGEST_PART;
    if (/[\uD800-\uDBFF]/.test(message.charAt(end - 1))) {
      end -= 1;
    }
    parts.push(message.slice(start, end));
    start = end;
  } while (start < message.length);
  return parts;
}

function joined(receive: (message: string) => void): (part: string) => void {
  let parts: string[] = [];
  return (payload) => {
    const header = HEADER.exec(payload);
    if (header === null) {
      return;
    }
    const index = Number(header[1]);
    if (index === 0) {
      parts = [];
    }
    if (index !== parts.length) {
      return;
    }
    parts.push(payload.slice(header[0].length));
    if (parts.length === Number(header[2])) {
      receive(parts.join(''));
    }
  };
}
