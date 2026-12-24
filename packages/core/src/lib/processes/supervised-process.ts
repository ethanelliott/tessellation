import cluster from 'node:cluster';

import type { HealthServerResponse } from '../health/health-server.js';
import type { TopicBackend } from '../topics/topic-backend.js';
import {
  type FromProcess,
  type ToProcess,
  toProcess,
  wrap,
} from './messages.js';

export const PROCESS_NUMBER = 'TESSELLATION_PROCESS';

export interface Channel {
  send: (message: object) => void;
  onMessage: (receive: (message: unknown) => void) => void;
  disconnect: () => void;
}

type Answer = (path: string) => Promise<HealthServerResponse | undefined>;

export class SupervisedProcess {
  private readonly receivers = new Map<
    string,
    Set<(message: string) => void>
  >();
  private answer: Answer | undefined;
  private stop: (() => void) | undefined;

  constructor(
    readonly number: number,
    private readonly channel: Channel,
  ) {
    channel.onMessage((received) => {
      const message = toProcess(received);
      if (message !== undefined) {
        this.receive(message);
      }
    });
  }

  started(): void {
    this.send({ kind: 'started' });
  }

  onStop(stop: () => void): void {
    this.stop = stop;
  }

  onAsk(answer: Answer): void {
    this.answer = answer;
  }

  leave(): void {
    this.channel.disconnect();
  }

  topics(): TopicBackend {
    return {
      publish: (topic, message) => {
        this.send({ kind: 'publish', topic, message });
      },
      subscribe: (topic, receive) => {
        const receivers = this.receivers.get(topic) ?? new Set();
        this.receivers.set(topic, receivers);
        receivers.add(receive);
        return () => receivers.delete(receive);
      },
      close: () => {
        this.receivers.clear();
        return Promise.resolve();
      },
    };
  }

  private send(message: FromProcess): void {
    this.channel.send(wrap(message));
  }

  private receive(message: ToProcess): void {
    switch (message.kind) {
      case 'stop':
        this.stop?.();
        break;
      case 'publish':
        for (const receive of this.receivers.get(message.topic) ?? []) {
          receive(message.message);
        }
        break;
      case 'ask':
        void this.reply(message.id, message.path);
        break;
    }
  }

  private async reply(id: number, path: string): Promise<void> {
    let response: HealthServerResponse | undefined;
    try {
      response = await this.answer?.(path);
    } catch (error) {
      response = {
        status: 500,
        contentType: 'text/plain; charset=utf-8',
        body: String(error),
      };
    }
    this.send({ kind: 'answer', id, response });
  }
}

let current: SupervisedProcess | undefined;

export function supervisedProcess(): SupervisedProcess | undefined {
  const { worker } = cluster;
  const number = Number(process.env[PROCESS_NUMBER]);
  if (worker === undefined || !Number.isInteger(number) || number < 1) {
    return undefined;
  }
  current ??= new SupervisedProcess(number, {
    send: (message) => {
      if (worker.isConnected()) {
        worker.send(message);
      }
    },
    onMessage: (receive) => {
      process.on('message', receive);
    },
    disconnect: () => {
      if (worker.isConnected()) {
        worker.disconnect();
      }
    },
  });
  return current;
}
