import {
  inject,
  InjectionToken,
  Logger,
  METRICS,
  onStart,
  provide,
  provideConfig,
  type ProvidedIn,
  type Provider,
  readinessCheck,
} from '@tessellation/core';
import type { Queue } from 'bullmq';
import { Redis, type RedisOptions } from 'ioredis';

import { BullMQConfig, type BullMQSettings } from './config.js';

/** The states `queue_jobs` reports. */
const JOB_STATES = [
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'failed',
  'completed',
] as const;

const BULLMQ_OPTIONS = new InjectionToken<BullMQSettings>('BULLMQ_OPTIONS', {
  factory: () => ({}),
});

/**
 * The connection to Redis (or Valkey, Dragonfly) that queues and workers
 * share. Usually used through `defineQueue()` and `provideWorker()` rather
 * than directly.
 */
export class BullMQ implements AsyncDisposable {
  static readonly providedIn: ProvidedIn = null;

  /** Used by queues. Commands fail while disconnected instead of waiting. */
  readonly redis: Redis;
  readonly settings: BullMQSettings;
  private readonly log = inject(Logger).child('bullmq');
  private readonly queues = new Map<string, Queue>();
  private lastError: string | undefined;

  constructor() {
    this.settings = {
      ...inject(BULLMQ_OPTIONS),
      ...inject(BullMQConfig, { optional: true }),
    };
    const s = this.settings;
    const options: RedisOptions = {
      ...(s.host === undefined ? {} : { host: s.host }),
      ...(s.port === undefined ? {} : { port: s.port }),
      ...(s.username === undefined ? {} : { username: s.username }),
      ...(s.password === undefined ? {} : { password: s.password }),
      ...(s.db === undefined ? {} : { db: s.db }),
      ...(s.tls === true ? { tls: {} } : {}),
      connectTimeout: this.timeout,
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    };
    this.redis =
      s.url === undefined ? new Redis(options) : new Redis(s.url, options);
    // ioredis reconnects by itself; log each new problem once instead of on
    // every attempt.
    this.redis.on('error', (error: Error) => {
      if (error.message !== this.lastError) {
        this.lastError = error.message;
        this.log.warn('Connection error', { err: error });
      }
    });
    this.redis.on('ready', () => {
      if (this.lastError !== undefined) {
        this.lastError = undefined;
        this.log.info('Reconnected');
      }
    });

    inject(METRICS, { optional: true })?.gauge(
      'queue_jobs',
      'Jobs in each queue by state. The same on every instance: aggregate with max, not sum.',
      {
        labels: ['queue', 'state'],
        collect: async (gauge) => {
          gauge.reset();
          await Promise.all(
            [...this.queues].map(async ([name, queue]) => {
              try {
                const counts = await queue.getJobCounts(...JOB_STATES);
                for (const state of JOB_STATES) {
                  gauge.set(counts[state] ?? 0, { queue: name, state });
                }
              } catch {
                // Unreachable: leave the queue out rather than fail the scrape.
              }
            }),
          );
        },
      },
    );
  }

  /** Key prefix for every queue. */
  get prefix(): string {
    return this.settings.prefix ?? 'bull';
  }

  /** Whether this instance runs workers. */
  get workersEnabled(): boolean {
    return this.settings.workers ?? true;
  }

  /** @internal The queue name used in keys: hashtagged if configured. */
  keyName(name: string): string {
    return this.settings.hashtags === true ? `{${name}}` : name;
  }

  /**
   * @internal A new connection for a worker, which BullMQ requires to wait
   * for commands indefinitely while reconnecting. The caller closes it.
   */
  workerConnection(): Redis {
    const connection = this.redis.duplicate({
      enableOfflineQueue: true,
      maxRetriesPerRequest: null,
      lazyConnect: false,
    });
    connection.on('error', () => undefined); // reported by the main connection
    return connection;
  }

  /** @internal Queues are created once per name and closed with the connection. */
  queue<Q extends Queue>(name: string, create: () => Q): Q {
    let queue = this.queues.get(name);
    if (queue === undefined) {
      queue = create();
      queue.on('error', (error: Error) =>
        this.log.warn('Queue error', { queue: name, err: error }),
      );
      this.queues.set(name, queue);
    }
    return queue as Q;
  }

  /** @internal Connects on start, retrying with backoff. */
  async connect(): Promise<void> {
    const attempts = this.settings.connectAttempts ?? 5;
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.ping();
        this.lastError = undefined;
        this.log.info('Connected', { attempt });
        return;
      } catch (error) {
        if (attempt >= attempts) {
          throw new Error('Could not connect to Redis.', { cause: error });
        }
        const delay = Math.min(200 * 2 ** (attempt - 1), 3000);
        this.log.warn('Could not connect; retrying', {
          attempt,
          delayMs: delay,
          err: error,
        });
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  /** Whether Redis answers a PING within the connect timeout. */
  async ping(): Promise<boolean> {
    await this.ready();
    await withTimeout(this.redis.ping(), this.timeout, 'PING timed out.');
    return true;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await Promise.allSettled([...this.queues.values()].map((q) => q.close()));
    this.queues.clear();
    try {
      await this.redis.quit();
    } catch {
      this.redis.disconnect();
    }
  }

  private get timeout(): number {
    return this.settings.connectTimeout ?? 5000;
  }

  /** Waits until the connection is ready, connecting if it never has. */
  private async ready(): Promise<void> {
    const redis = this.redis;
    if (redis.status === 'ready') {
      return;
    }
    if (redis.status === 'wait' || redis.status === 'end') {
      redis.connect().catch(() => undefined); // errors arrive as 'error' events
    }
    await withTimeout(
      new Promise<void>((resolve) => {
        if (redis.status === 'ready') {
          resolve();
        } else {
          redis.once('ready', () => resolve());
        }
      }),
      this.timeout,
      `Not connected (${redis.status}).`,
    );
  }
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Connects to Redis for BullMQ for the lifetime of the application: checks
 * the connection on start, adds a `redis` readiness check, and closes queues
 * and the connection on shutdown. Then define queues with `defineQueue()`
 * and process them with `provideWorker()`.
 *
 * ```ts
 * await bootstrapApplication({
 *   providers: [provideBullMQ(), provideWorker(EmailQueue, sendEmail)],
 * });
 * ```
 */
export function provideBullMQ(options: BullMQSettings = {}): Provider[] {
  return [
    provide(BULLMQ_OPTIONS, { useValue: options }),
    provideConfig(BullMQConfig),
    BullMQ,
    onStart(() => inject(BullMQ).connect()),
    readinessCheck('redis', () => inject(BullMQ).ping(), { timeout: 2000 }),
  ];
}
