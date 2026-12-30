import { setTimeout as sleep } from 'node:timers/promises';
import { inspect } from 'node:util';

import {
  type Application,
  createApplication,
  defineTopic,
  type FinishedSpan,
  HealthService,
  inject,
  Jobs,
  JobsConfig,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfig,
  provideConfigValues,
  provideJob,
  provideMetrics,
  type Provider,
  provideTracing,
  runInInjectionContext,
  TopicsConfig,
  Tracer,
} from '@tessellation/core';
import { randomHex } from '@tessellation/core/integration';
import type { Job } from 'bullmq';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it, inject as provided } from 'vitest';

import {
  defineQueue,
  provideBullMQ,
  provideWorker,
  type QueueDefinition,
  UnrecoverableError,
} from '../index.js';

const redisUrl = provided('redisUrl');
const hashtags = provided('hashtags');

const apps: Application[] = [];
const prefixes: string[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  const redis = new Redis(redisUrl);
  for (const prefix of prefixes.splice(0)) {
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  }
  await redis.quit();
});

async function eventually(
  predicate: () => boolean | Promise<boolean>,
  timeout = 5000,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!(await predicate())) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for a condition.');
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

class Greeter {
  greet(name: string): string {
    return `Hello, ${name}`;
  }
}

interface Started {
  app: Application;
  logs: LogRecord[];
  spans: FinishedSpan[];
  prefix: string;
}

async function start(
  providers: Provider[],
  { application = 'app', ...config }: Record<string, unknown> = {},
  prefix = `test-${randomHex(6)}`,
): Promise<Started> {
  prefixes.push(prefix);
  const logs: LogRecord[] = [];
  const spans: FinishedSpan[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({
        application: { name: application },
        bullmq: { url: redisUrl, prefix, hashtags, ...config },
        logging: { level: 'debug' },
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideMetrics({ processMetrics: false }),
      provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
      provideBullMQ(),
      ...providers,
    ],
  });
  apps.push(app);
  await app.start();
  return { app, logs, spans, prefix };
}

function add<Data>(
  app: Application,
  queue: QueueDefinition<Data>,
  data: Data,
): Promise<Job<Data>> {
  return runInInjectionContext(app.injector, () =>
    inject(queue).add('job', data),
  ) as Promise<Job<Data>>;
}

describe('defineQueue and provideWorker', () => {
  it('processes jobs in the injection context, with logs and metrics', async () => {
    const Greetings = defineQueue<{ name: string }, string>('greetings');
    const results: string[] = [];
    const { app, logs } = await start([
      provideWorker({
        queue: Greetings,
        run: ({ data }) => {
          const greeting = inject(Greeter).greet(data.name);
          results.push(greeting);
          return greeting;
        },
      }),
    ]);

    const job = await add(app, Greetings, { name: 'Ada' });
    await eventually(() => results.length === 1);
    await eventually(async () => (await job.getState()) === 'completed');

    expect(results).toEqual(['Hello, Ada']);
    expect(
      (await app.injector.get(Greetings).getJob(job.id ?? ''))?.returnvalue,
    ).toBe('Hello, Ada');
    const finished = logs.find((record) => record.message === 'Job finished');
    expect(finished?.fields).toMatchObject({
      queue: 'greetings',
      jobId: job.id,
      jobName: 'job',
      attempt: 1,
    });
    expect(logs.map((record) => record.message)).toContain('Worker started');
    const metrics = await app.injector.get(MetricsRegistry).render();
    expect(metrics).toContain(
      'queue_job_duration_seconds_count{queue="greetings",outcome="success"} 1',
    );
  });

  it('continues the trace that added the job', async () => {
    const Traced = defineQueue<{ n: number }>('traced');
    let done = false;
    const { app, spans } = await start([
      provideWorker({
        queue: Traced,
        run: () => {
          done = true;
        },
      }),
    ]);

    await runInInjectionContext(app.injector, () =>
      inject(Tracer).span('request', () => inject(Traced).add('job', { n: 1 })),
    );
    await eventually(() => done);
    await eventually(() =>
      spans.some((span) => span.name === 'queue process traced'),
    );

    const request = spans.find((span) => span.name === 'request');
    const producer = spans.find((span) => span.name === 'queue add traced');
    const consumer = spans.find((span) => span.name === 'queue process traced');
    expect(producer).toMatchObject({
      kind: 'producer',
      traceId: request?.traceId,
      parentSpanId: request?.spanId,
      attributes: {
        'messaging.system': 'bullmq',
        'messaging.destination.name': 'traced',
      },
    });
    expect(consumer).toMatchObject({
      kind: 'consumer',
      traceId: request?.traceId,
      parentSpanId: producer?.spanId,
      attributes: { 'bullmq.job.attempt': 1 },
    });
  });

  it('retries failed attempts and logs whether a failure is final', async () => {
    const Flaky = defineQueue<{ failTimes: number }>('flaky', {
      defaultJobOptions: { attempts: 2 },
    });
    const attempts: number[] = [];
    const { app, logs } = await start([
      provideWorker({
        queue: Flaky,
        run: ({ attempt, data }) => {
          attempts.push(attempt);
          if (attempts.length <= data.failTimes) {
            throw new Error(`attempt ${attempts.length} failed`);
          }
        },
      }),
    ]);

    const job = await add(app, Flaky, { failTimes: 1 });
    await eventually(async () => (await job.getState()) === 'completed');

    expect(attempts).toEqual([1, 2]);
    const retried = logs.find(
      (record) => record.message === 'Job failed; it will be retried',
    );
    expect(retried).toMatchObject({
      level: 'warn',
      fields: { attempt: 1, willRetry: true },
    });
    const metrics = await app.injector.get(MetricsRegistry).render();
    expect(metrics).toContain(
      'queue_job_duration_seconds_count{queue="flaky",outcome="failure"} 1',
    );
    expect(metrics).toContain(
      'queue_job_duration_seconds_count{queue="flaky",outcome="success"} 1',
    );
  });

  it('does not retry an UnrecoverableError', async () => {
    const Broken = defineQueue('broken', {
      defaultJobOptions: { attempts: 3 },
    });
    let calls = 0;
    const { app, logs } = await start([
      provideWorker({
        queue: Broken,
        run: () => {
          calls += 1;
          throw new UnrecoverableError('bad input');
        },
      }),
    ]);

    const job = await add(app, Broken, {});
    await eventually(async () => (await job.getState()) === 'failed');

    expect(calls).toBe(1);
    expect(
      logs.find((record) => record.message === 'Job failed'),
    ).toMatchObject({ level: 'error', fields: { willRetry: false } });
  });

  it('runs no workers where bullmq.workers is false', async () => {
    const Idle = defineQueue('idle');
    let calls = 0;
    const { app, logs } = await start(
      [
        provideWorker({
          queue: Idle,
          run: () => {
            calls += 1;
          },
        }),
      ],
      { workers: false },
    );

    await add(app, Idle, {});
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(calls).toBe(0);
    const counts = await app.injector.get(Idle).getJobCounts('waiting');
    expect(counts['waiting']).toBe(1);
    expect(logs.map((record) => record.message)).toContain(
      'Workers are disabled in this instance',
    );
    const metrics = await app.injector.get(MetricsRegistry).render();
    expect(metrics).toContain('queue_jobs{queue="idle",state="waiting"} 1');
    expect(metrics).toContain('queue_jobs{queue="idle",state="active"} 0');
  });

  it('lets active jobs finish on shutdown', async () => {
    const Slow = defineQueue('slow');
    let started = false;
    let finished = false;
    const { app, prefix } = await start([
      provideWorker({
        queue: Slow,
        run: async () => {
          started = true;
          await new Promise((resolve) => setTimeout(resolve, 300));
          finished = true;
        },
      }),
    ]);

    const job = await add(app, Slow, {});
    await eventually(() => started);
    await app.stop();

    expect(finished).toBe(true);
    const redis = new Redis(redisUrl);
    const state = await redis.hget(
      `${prefix}:${job.queueName}:${job.id}`,
      'finishedOn',
    );
    await redis.quit();
    expect(state).not.toBeNull();
  });

  it('returns a job its shutdown interrupts to the queue, without using an attempt', async () => {
    const Long = defineQueue('long');
    let started = false;
    const { app, logs, prefix } = await start([
      provideWorker({
        queue: Long,
        run: async ({ signal }) => {
          started = true;
          await new Promise((resolve) =>
            signal.addEventListener('abort', resolve),
          );
          signal.throwIfAborted();
        },
      }),
    ]);
    const job = await add(app, Long, {});
    await eventually(() => started);

    await app.stop();

    expect(logs.map((record) => record.message)).toContain(
      'Job interrupted by shutdown; returned to the queue',
    );
    expect(logs.map((record) => record.message)).not.toContain('Job failed');

    const attempts: number[] = [];
    const second = await start(
      [
        provideWorker({
          queue: Long,
          run: ({ attempt }) => {
            attempts.push(attempt);
          },
        }),
      ],
      {},
      prefix,
    );
    await eventually(() => attempts.length === 1);
    expect(attempts).toEqual([1]);
    const rerun = await second.app.injector.get(Long).getJob(job.id ?? '');
    await eventually(async () => (await rerun?.getState()) === 'completed');
  });

  it('fails a job that throws something else as the worker closes', async () => {
    const Failing = defineQueue('failing');
    let started = false;
    const { app, logs } = await start([
      provideWorker({
        queue: Failing,
        run: async ({ signal }) => {
          started = true;
          await new Promise((resolve) =>
            signal.addEventListener('abort', resolve),
          );
          throw new Error('bad input');
        },
      }),
    ]);
    await add(app, Failing, {});
    await eventually(() => started);

    await app.stop();

    expect(logs.map((record) => record.message)).toContain('Job failed');
  });

  it('rejects invalid queue names', () => {
    expect(() => defineQueue('a:b')).toThrow('Invalid queue name');
    expect(() => defineQueue('{x}')).toThrow('Invalid queue name');
  });
});

describe('the bullmq job backend', () => {
  const shared = provideConfig(JobsConfig, { backend: 'bullmq' });

  const hourly = (name: string): Provider[] => [
    shared,
    provideJob({ name, schedule: { every: '1h' }, run: () => undefined }),
  ];

  it('runs each occurrence once, however many instances schedule it', async () => {
    const runs: number[] = [];
    const replica = (): Provider[] => [
      shared,
      provideJob({
        name: 'tick',
        schedule: { every: 200 },
        run: ({ scheduledAt }) => {
          runs.push(scheduledAt.getTime());
        },
      }),
    ];
    const first = await start(replica());
    await start(replica(), {}, first.prefix);

    await eventually(() => runs.length >= 5, 5000);

    const redis = new Redis(redisUrl);
    const keys = await redis.keys(`${first.prefix}:*scheduled-jobs*`);
    await redis.quit();
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(runs).size).toBe(runs.length);
  });

  it('removes the schedules of jobs no instance schedules any more', async () => {
    const old = await start([
      shared,
      provideJob({
        name: 'old',
        schedule: { every: '1h' },
        run: () => undefined,
      }),
    ]);
    await old.app.stop();

    const { app, logs } = await start(
      [
        shared,
        provideJob({
          name: 'new',
          schedule: { cron: '0 3 * * *' },
          run: () => undefined,
        }),
      ],
      {},
      old.prefix,
    );

    expect(
      logs.find(
        (record) =>
          record.message ===
          'Removed the schedule of a job that is not scheduled',
      )?.fields,
    ).toMatchObject({ job: 'old' });
    await app.injector.get(Jobs).trigger('new');
  });

  it('gives applications that share a prefix their own runs', async () => {
    const runs: string[] = [];
    const ticking = (name: string): Provider[] => [
      shared,
      provideJob({
        name,
        schedule: { every: 100 },
        run: () => {
          runs.push(name);
        },
      }),
    ];
    const orders = await start(ticking('orders-tick'), {
      application: 'orders',
    });
    const billing = await start(
      ticking('billing-tick'),
      { application: 'team:billing' },
      orders.prefix,
    );
    const count = (name: string): number =>
      runs.filter((run) => run === name).length;

    await eventually(
      () => count('orders-tick') >= 5 && count('billing-tick') >= 5,
    );

    const messages = [...orders.logs, ...billing.logs].map(
      ({ message }) => message,
    );
    expect(messages.filter((text) => /Skipped|Another/.test(text))).toEqual([]);
  });

  it('moves its schedules out of the queue applications used to share', async () => {
    const before = { jobsQueue: 'scheduled-jobs' };
    const orders = await start(hourly('orders-job'), {
      ...before,
      application: 'orders',
    });
    const billing = await start(
      hourly('billing-job'),
      { ...before, application: 'billing' },
      orders.prefix,
    );
    await orders.app.stop();
    await billing.app.stop();

    await start(hourly('orders-job'), { application: 'orders' }, orders.prefix);

    const redis = new Redis(redisUrl);
    const schedules = await redis.keys(`${orders.prefix}:*:repeat:*-job`);
    await redis.quit();
    expect(
      schedules
        .map((key) => key.slice(orders.prefix.length).replaceAll(/[{}]/g, ''))
        .toSorted(),
    ).toEqual([
      ':scheduled-jobs-orders:repeat:orders-job',
      ':scheduled-jobs:repeat:billing-job',
    ]);
  });

  it('keeps the schedules of another application in the same queue, and warns', async () => {
    const jobsQueue = 'shared-jobs';
    const orders = await start(hourly('orders-job'), {
      application: 'orders',
      jobsQueue,
    });
    const billing = await start(
      hourly('billing-job'),
      { application: 'billing', jobsQueue },
      orders.prefix,
    );

    const redis = new Redis(redisUrl);
    const schedules = await redis.keys(`${orders.prefix}:*:repeat:*-job`);
    await redis.quit();
    expect(schedules).toHaveLength(2);
    expect(
      billing.logs.find((record) =>
        record.message.startsWith('Another application schedules jobs'),
      ),
    ).toMatchObject({
      level: 'warn',
      fields: { job: 'orders-job', owner: 'orders', queue: jobsQueue },
    });
  });
});

describe('provideBullMQ', () => {
  it('reports readiness and fails to start when Redis is unreachable', async () => {
    const { app } = await start([]);
    const readiness = await app.injector.get(HealthService).readiness();
    expect(readiness.checks['redis'].status).toBe('up');

    const unreachable = createApplication({
      providers: [
        provideConfigValues({
          bullmq: {
            url: 'redis://127.0.0.1:1',
            connectAttempts: 2,
            connectTimeout: '300ms',
          },
          logging: { level: 'silent' },
        }),
        provideBullMQ(),
      ],
    });
    await expect(unreachable.start()).rejects.toThrow(
      'Could not connect to Redis.',
    );
  });

  it('stops at once while it tries to connect', async () => {
    const app = createApplication({
      providers: [
        provideConfigValues({
          bullmq: { url: 'redis://127.0.0.1:1', connectAttempts: 100 },
          logging: { level: 'silent' },
        }),
        provideBullMQ(),
      ],
    });
    const started = app.start();
    await sleep(1000);
    const stoppedAt = performance.now();
    const [start] = await Promise.allSettled([started, app.stop()]);

    expect(start).toMatchObject({ reason: { name: 'ApplicationStateError' } });
    expect(performance.now() - stoppedAt).toBeLessThan(400);
  });

  it('refuses a URL it cannot read, without its password', async () => {
    const failed = await start([], {
      url: 'redis://:hun/ter2@cache:6379',
    }).catch((error: unknown) => error);
    expect(inspect(failed)).toContain('bullmq.url is not a valid URL');
    expect(inspect(failed)).not.toContain('ter2');
  });

  it('puts queue names in hashtags when configured', async () => {
    const Tagged = defineQueue('tagged');
    const { app, prefix } = await start([], { hashtags: true });

    await add(app, Tagged, {});

    const redis = new Redis(redisUrl);
    const keys = await redis.keys(`${prefix}:*`);
    await redis.quit();
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.every((key) => key.startsWith(`${prefix}:{tagged}:`))).toBe(
      true,
    );
  });
});

describe('the redis topic backend', () => {
  it('delivers topic values to the subscribers on every instance', async () => {
    const Greetings = defineTopic<{ text: string }>('greetings');
    const prefix = `test-${randomHex(6)}`;
    const shared = [provideConfig(TopicsConfig, { backend: 'redis' })];
    const first = await start(shared, {}, prefix);
    const second = await start(shared, {}, prefix);
    const seen: string[] = [];
    first.app
      .get(Greetings)
      .subscribe(({ text }) => seen.push(`first ${text}`));
    second.app
      .get(Greetings)
      .subscribe(({ text }) => seen.push(`second ${text}`));

    const redis = new Redis(redisUrl);
    await eventually(async () => {
      const counts = await redis.pubsub('NUMSUB', `${prefix}:topics:greetings`);
      return counts[1] === 2;
    });
    await redis.quit();

    first.app.get(Greetings).publish({ text: 'hello' });
    await eventually(() => seen.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(seen.sort()).toEqual(['first hello', 'second hello']);
  });
});
