import { inject, Logger, MetricsRegistry } from '@tessellation/core';
import pg from 'pg';

import type { DatabaseDefinition } from './definition.js';
import { OneAtATime } from './one-at-a-time.js';

type Receive = (payload: string) => void;

export interface Subscription {
  readonly channel: string;
  readonly receive: Receive;
  readonly connected?: () => void;
}

export interface Notification {
  readonly channel: string;
  readonly payload: string;
}

const PING_EVERY = 30_000;
const QUERY_TIMEOUT = 10_000;

interface Connection {
  readonly client: pg.Client;
  readonly queries: OneAtATime;
  readonly ended: Promise<void>;
}

export class Listener implements AsyncDisposable {
  private readonly subscriptions = new Set<Subscription>();
  private readonly closing = new AbortController();
  private attempt: Promise<Connection>;
  private readonly running: Promise<void>;
  private connected = false;

  constructor(
    private readonly options: pg.ClientConfig,
    private readonly log: Logger,
  ) {
    this.attempt = this.open();
    this.running = this.run();
  }

  get isConnected(): boolean {
    return this.connected;
  }

  subscribe(subscription: Subscription): () => void {
    this.subscriptions.add(subscription);
    this.attempt
      .then(({ queries }) => queries.query(listen(subscription.channel)))
      .catch((error: unknown) => {
        this.log.debug('Listening when the connection is back', {
          channel: subscription.channel,
          err: error,
        });
      });
    return () => {
      this.subscriptions.delete(subscription);
    };
  }

  async notify(notifications: readonly Notification[]): Promise<void> {
    const { queries } = await this.attempt;
    await queries.query(
      'select pg_notify(channel, payload) from unnest($1::text[], $2::text[]) as sent (channel, payload)',
      [
        notifications.map(({ channel }) => channel),
        notifications.map(({ payload }) => payload),
      ],
    );
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.closing.abort();
    await Promise.allSettled([
      this.attempt.then(({ client }) => client.end()),
      this.running,
    ]);
  }

  private async run(): Promise<void> {
    let failures = 0;
    for (;;) {
      try {
        const { ended } = await this.attempt;
        failures = 0;
        await ended;
      } catch (error) {
        failures += 1;
        this.log.warn('Could not listen for notifications; retrying', {
          err: error,
        });
      }
      await this.pause(Math.min(200 * 2 ** failures, 5000));
      if (this.closed) {
        return;
      }
      this.attempt = this.open();
    }
  }

  private get closed(): boolean {
    return this.closing.signal.aborted;
  }

  private pause(ms: number): Promise<void> {
    const { signal } = this.closing;
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private async open(): Promise<Connection> {
    const client = new pg.Client({
      ...this.options,
      password: this.options.password,
      query_timeout: QUERY_TIMEOUT,
    });
    const queries = new OneAtATime(client);
    const ended = new Promise<void>((resolve) => {
      client.once('end', resolve);
    });
    client.on('error', (error) => {
      this.log.warn('Lost the connection that listens for notifications', {
        err: error,
      });
    });
    client.on('notification', ({ channel, payload = '' }) => {
      this.receive(channel, payload);
    });
    try {
      await client.connect();
      const channels = new Set(
        [...this.subscriptions].map(({ channel }) => channel),
      );
      for (const channel of channels) {
        await queries.query(listen(channel));
      }
    } catch (error) {
      await Promise.allSettled([client.end()]);
      throw error;
    }
    this.connected = true;
    client.once('end', () => {
      this.connected = false;
    });
    this.keepAlive(client, queries);
    for (const { connected } of this.subscriptions) {
      connected?.();
    }
    return { client, queries, ended };
  }

  private keepAlive(client: pg.Client, queries: OneAtATime): void {
    const pings = setInterval(() => {
      queries.query('select 1').catch((error: unknown) => {
        this.log.warn('The connection that listens for notifications stopped', {
          err: error,
        });
        return client.end();
      });
    }, PING_EVERY);
    client.once('end', () => {
      clearInterval(pings);
    });
  }

  private receive(channel: string, payload: string): void {
    for (const subscription of this.subscriptions) {
      if (subscription.channel === channel) {
        subscription.receive(payload);
      }
    }
  }
}

export class Listeners implements AsyncDisposable {
  private readonly log = inject(Logger);
  private readonly listeners = new Map<string, Listener>();

  constructor() {
    inject(MetricsRegistry).gauge(
      'db_listener_up',
      'Whether the connection that listens for notifications is up (1) or not (0).',
      {
        labels: ['database'],
        collect: (gauge) => {
          for (const [database, { isConnected }] of this.listeners) {
            gauge.set(isConnected ? 1 : 0, { database });
          }
        },
      },
    );
  }

  for(database: DatabaseDefinition, options: pg.ClientConfig): Listener {
    const { name } = database;
    const listener =
      this.listeners.get(name) ?? new Listener(options, this.log.child(name));
    this.listeners.set(name, listener);
    return listener;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await Promise.all(
      [...this.listeners.values()].map((listener) =>
        listener[Symbol.asyncDispose](),
      ),
    );
  }
}

function listen(channel: string): string {
  return `listen ${pg.escapeIdentifier(channel)}`;
}
