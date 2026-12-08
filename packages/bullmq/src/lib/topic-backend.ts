import { inject, Logger } from '@tessellation/core';
import type { TopicBackend } from '@tessellation/core/integration';
import type { Redis } from 'ioredis';

import { BullMQ } from './bullmq.js';

type Receiver = (message: string) => void;

export class RedisTopicBackend implements TopicBackend {
  private readonly bullmq = inject(BullMQ);
  private readonly log = inject(Logger).child('topics');
  private readonly publisher: Redis = this.bullmq.workerConnection();
  private readonly subscriber: Redis = this.bullmq.workerConnection();
  private readonly receivers = new Map<string, Set<Receiver>>();

  constructor() {
    this.subscriber.on('message', (channel: string, message: string) => {
      for (const receive of this.receivers.get(channel) ?? []) {
        receive(message);
      }
    });
  }

  publish(topic: string, message: string): void {
    this.publisher
      .publish(this.channel(topic), message)
      .catch((error: unknown) => {
        this.log.warn('Could not publish a topic message', {
          topic,
          err: error,
        });
      });
  }

  subscribe(topic: string, receive: Receiver): () => void {
    const channel = this.channel(topic);
    let receivers = this.receivers.get(channel);
    if (receivers === undefined) {
      receivers = new Set();
      this.receivers.set(channel, receivers);
      this.subscriber.subscribe(channel).catch((error: unknown) => {
        this.log.warn('Could not subscribe to a topic', { topic, err: error });
      });
    }
    receivers.add(receive);
    return () => {
      receivers.delete(receive);
    };
  }

  async close(): Promise<void> {
    this.receivers.clear();
    await Promise.allSettled([this.publisher.quit(), this.subscriber.quit()]);
  }

  private channel(topic: string): string {
    return `${this.bullmq.prefix}:topics:${topic}`;
  }
}
