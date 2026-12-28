import {
  type ConfigValues,
  type Gauge,
  inject,
  Logger,
  MetricsRegistry,
  onStart,
  provideConfig,
  type Provider,
  readinessCheck,
} from '@tessellation/core';
import {
  dependsOn,
  parsedUrl,
  provideJobBackend,
  provideTopicBackend,
} from '@tessellation/core/integration';
import type { Queue } from 'bullmq';
import { Redis, type RedisOptions } from 'ioredis';

import { BullMQConfig, type BullMQSettings } from './config.js';
import { BullMQJobBackend } from './job-backend.js';
import { RedisTopicBackend } from './topic-backend.js';

const JOB_STATES = [
  'waiting',
  'active',
  'delayed',
  'prioritized',
  'failed',
  'completed',
] as const;

function redisOptions(s: BullMQSettings, timeout: number): RedisOptions {
  return {
    ...(s.host === undefined ? {} : { host: s.host }),
    ...(s.port === undefined ? {} : { port: s.port }),
    ...(s.username === undefined ? {} : { username: s.username }),
    ...(s.password === undefined ? {} : { password: s.password.reveal() }),
    ...(s.db === undefined ? {} : { db: s.db }),
    ...(s.tls ? { tls: {} } : {}),
    connectTimeout: timeout,
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  };
}

/** The Redis connection that queues and workers share. */
export class BullMQ implements AsyncDisposable {
  /** Used by queues. Commands fail while disconnected instead of waiting. */
  readonly redis: Redis;
  readonly settings: BullMQSettings;
  private readonly log = inject(Logger).child('bullmq');
  private readonly queues = new Map<string, Queue>();
  private lastError: string | undefined;

  constructor() {
    this.settings = inject(BullMQConfig);
    const { url } = this.settings;
    const options = redisOptions(this.settings, this.timeout);
    this.redis =
      url === undefined
        ? new Redis(options)
        : new Redis(parsedUrl(url, 'bullmq.url').href, options);
    this.watchConnection();
    inject(MetricsRegistry).gauge(
      'queue_jobs',
      'Jobs in each queue by state. The same on every instance: aggregate with max, not sum.',
      { labels: ['queue', 'state'], collect: (gauge) => this.countJobs(gauge) },
    );
  }

  private watchConnection(): void {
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
  }

  private async countJobs(gauge: Gauge): Promise<void> {
    gauge.reset();
    await Promise.all(
      [...this.queues].map(async ([name, queue]) => {
        try {
          const counts = await queue.getJobCounts(...JOB_STATES);
          for (const state of JOB_STATES) {
            gauge.set(counts[state] ?? 0, { queue: name, state });
          }
        } catch (error) {
          this.log.warn('Could not count jobs', { queue: name, err: error });
        }
      }),
    );
  }

  /** Key prefix for every queue. */
  get prefix(): string {
    return this.settings.prefix;
  }

  /** Whether this instance runs workers. */
  get workersEnabled(): boolean {
    return this.settings.workers;
  }

  keyName(name: string): string {
    return this.settings.hashtags ? `{${name}}` : name;
  }

  workerConnection(): Redis {
    const connection = this.redis.duplicate({
      enableOfflineQueue: true,
      maxRetriesPerRequest: null,
      lazyConnect: false,
    });
    connection.on('error', () => undefined);
    return connection;
  }

  queue<Q extends Queue>(name: string, create: () => Q): Q {
    let queue = this.queues.get(name);
    if (queue === undefined) {
      queue = create();
      queue.on('error', (error: Error) =>
        this.log.warn('Queue error', { queue: name, err: error }),
      );
      this.queues.set(name, queue);
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a name always maps to the queue its first create() made.
    return queue as Q;
  }

  async connect(): Promise<void> {
    const attempts = this.settings.connectAttempts;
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
    } catch (error) {
      this.log.warn('Redis did not quit cleanly; disconnecting', {
        err: error,
      });
      this.redis.disconnect();
    }
  }

  private get timeout(): number {
    return this.settings.connectTimeout;
  }

  private async ready(): Promise<void> {
    const redis = this.redis;
    if (redis.status === 'ready') {
      return;
    }
    if (redis.status === 'wait' || redis.status === 'end') {
      // eslint-disable-next-line tessellation/require-error-cause -- the 'error' listener logs connection failures.
      redis.connect().catch(() => undefined);
    }
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const onReady = (): void => {
      resolve(undefined);
    };
    redis.once('ready', onReady);
    try {
      await withTimeout(
        promise,
        this.timeout,
        `Not connected (${redis.status}).`,
      );
    } finally {
      redis.off('ready', onReady);
    }
  }
}

dependsOn(BullMQ, BullMQConfig);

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
 * Connects to Redis for BullMQ for the lifetime of the application, with a
 * `redis` readiness check. Also provides the `bullmq` job backend: with
 * `jobs.backend: bullmq`, each occurrence of a `provideJob()` job runs once
 * across every instance. And the `redis` topic backend: with
 * `topics.backend: redis`, topic values reach the subscribers on every
 * instance. `settings` are defaults that the `bullmq` config
 * section overrides.
 */
export function provideBullMQ(
  settings?: ConfigValues<typeof BullMQConfig>,
): Provider[] {
  return [
    provideConfig(BullMQConfig, settings),
    BullMQ,
    onStart(async () => {
      await inject(BullMQ).connect();
    }),
    readinessCheck('redis', () => inject(BullMQ).ping(), { timeout: 2000 }),
    provideJobBackend('bullmq', () => new BullMQJobBackend()),
    provideTopicBackend('redis', () => new RedisTopicBackend()),
  ];
}
