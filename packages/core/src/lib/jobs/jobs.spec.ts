import { setTimeout as sleep } from 'node:timers/promises';

import { afterEach, describe, expect, it } from 'vitest';

import {
  type Application,
  createApplication,
  CronSchedule,
  type FinishedSpan,
  inject,
  InjectionToken,
  JOB_LOCK,
  type JobDefinition,
  type JobLock,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfigValues,
  provideJob,
  provideMetrics,
  provideTracing,
  type Provider,
  Scheduler,
} from '../../index.js';

const next = (expression: string, from: string) =>
  new CronSchedule(expression).next(new Date(from)).toISOString();

describe('CronSchedule', () => {
  it('treats a day field starting with * as unrestricted, like Vixie cron', () => {
    // Odd days that are Mondays, not odd days or Mondays.
    expect(next('0 0 */2 * mon', '2026-12-07T00:00:00Z')).toBe(
      '2026-12-21T00:00:00.000Z',
    );
  });

  it('finds the next matching minute', () => {
    expect(next('*/15 * * * *', '2026-01-01T10:07:30Z')).toBe(
      '2026-01-01T10:15:00.000Z',
    );
    expect(next('0 3 * * *', '2026-01-01T10:00:00Z')).toBe(
      '2026-01-02T03:00:00.000Z',
    );
    expect(next('30 9 * * mon-fri', '2026-01-02T10:00:00Z')).toBe(
      '2026-01-05T09:30:00.000Z',
    );
    expect(next('0 0 1 jan,jul *', '2026-02-10T00:00:00Z')).toBe(
      '2026-07-01T00:00:00.000Z',
    );
    expect(next('0 12 * * 7', '2026-01-01T00:00:00Z')).toBe(
      '2026-01-04T12:00:00.000Z',
    );
    expect(next('5-10/5 * * * *', '2026-01-01T00:06:00Z')).toBe(
      '2026-01-01T00:10:00.000Z',
    );
    expect(next('@hourly', '2026-01-01T00:00:00Z')).toBe(
      '2026-01-01T01:00:00.000Z',
    );
  });

  it('matches either day field when both are restricted, like cron', () => {
    // The 13th, or any Friday.
    expect(next('0 0 13 * fri', '2026-01-01T00:00:00Z')).toBe(
      '2026-01-02T00:00:00.000Z',
    );
    expect(next('0 0 13 * fri', '2026-01-10T00:00:00Z')).toBe(
      '2026-01-13T00:00:00.000Z',
    );
  });

  it('handles leap days and rejects impossible dates and bad input', () => {
    expect(next('0 0 29 2 *', '2026-03-01T00:00:00Z')).toBe(
      '2028-02-29T00:00:00.000Z',
    );
    expect(() => new CronSchedule('0 0 30 2 *').next(new Date())).toThrow(
      'never matches',
    );
    expect(() => new CronSchedule('* * *')).toThrow('expected 5 fields');
    expect(() => new CronSchedule('61 * * * *')).toThrow('bad minute "61"');
    expect(() => new CronSchedule('* * * foo *')).toThrow('bad month "foo"');
    expect(() => new CronSchedule('*/0 * * * *')).toThrow('bad minute');
  });
});

describe('jobs', () => {
  const apps: Application[] = [];
  afterEach(async () => {
    await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
  });

  async function start(
    jobs: JobDefinition[],
    config: Record<string, unknown> = {},
    extra: Provider[] = [],
  ): Promise<{ app: Application; logs: LogRecord[] }> {
    const logs: LogRecord[] = [];
    const app = createApplication({
      providers: [
        provideConfigValues({ logging: { level: 'debug' }, ...config }),
        provide(LOG_SINK, {
          useValue: { write: (record) => logs.push(record) },
        }),
        ...jobs.map((job) => provideJob(job)),
        ...extra,
      ],
    });
    apps.push(app);
    await app.start();
    return { app, logs };
  }

  it('runs on an interval, in the injection context, with logs scoped to the run', async () => {
    const GREETING = new InjectionToken<string>('GREETING', {
      factory: () => 'hi',
    });
    const runs: string[] = [];
    const { logs } = await start([
      {
        name: 'tick',
        schedule: { every: 20 },
        run: ({ runId }) => {
          runs.push(`${inject(GREETING)} ${runId}`);
        },
      },
    ]);

    await expect
      .poll(() => runs.length, { timeout: 2000 })
      .toBeGreaterThanOrEqual(3);
    const started = logs.filter((record) => record.message === 'Job started');
    expect(started[0]?.fields).toMatchObject({
      job: 'tick',
      runId: expect.any(String),
    });
    expect(new Set(started.map((record) => record.fields['runId'])).size).toBe(
      started.length,
    );
  });

  it('skips a run while the previous one is still going', async () => {
    let active = 0;
    let overlapped = false;
    let runs = 0;
    const { app, logs } = await start([
      {
        name: 'slow',
        schedule: { every: 10 },
        run: async () => {
          active += 1;
          overlapped ||= active > 1;
          runs += 1;
          await sleep(60);
          active -= 1;
        },
      },
    ]);

    await expect.poll(() => runs, { timeout: 2000 }).toBeGreaterThanOrEqual(2);
    expect(overlapped).toBe(false);
    expect(
      logs.some((record) => record.message.startsWith('Skipped a run')),
    ).toBe(true);
    expect(app.injector.get(Scheduler).status()[0]).toMatchObject({
      name: 'slow',
      schedule: 'every 10ms',
    });
  });

  it('aborts on timeout and keeps scheduling after failures', async () => {
    const reasons: string[] = [];
    let failures = 0;
    const { logs } = await start([
      {
        name: 'timeout',
        schedule: '@yearly',
        runOnStart: true,
        timeout: 20,
        run: async ({ signal }) => {
          await new Promise((resolve) =>
            signal.addEventListener('abort', resolve),
          );
          reasons.push((signal.reason as Error).name);
        },
      },
      {
        name: 'flaky',
        schedule: { every: 15 },
        run: () => {
          failures += 1;
          throw new Error(`failure ${failures}`);
        },
      },
    ]);

    await expect.poll(() => reasons).toEqual(['TimeoutError']);
    await expect
      .poll(() => failures, { timeout: 2000 })
      .toBeGreaterThanOrEqual(2);
    expect(
      logs.find((record) => record.message === 'Job failed')?.fields,
    ).toMatchObject({
      job: 'flaky',
      err: expect.any(Error),
    });
  });

  it('aborts and waits for running jobs on shutdown', async () => {
    const events: string[] = [];
    const { app } = await start([
      {
        name: 'long',
        schedule: '@daily',
        runOnStart: true,
        run: async ({ signal }) => {
          events.push('started');
          await new Promise((resolve) =>
            signal.addEventListener('abort', resolve),
          );
          await sleep(10);
          events.push('cleaned up');
        },
      },
    ]);
    await expect.poll(() => events).toEqual(['started']);

    await app.stop();

    expect(events).toEqual(['started', 'cleaned up']);
  });

  it('can be disabled, rescheduled and triggered through config and code', async () => {
    const runs: string[] = [];
    const job = (name: string): JobDefinition => ({
      name,
      schedule: '@yearly',
      run: () => {
        runs.push(name);
      },
    });
    const { app } = await start([job('a'), job('b')], {
      jobs: { disabled: ['b'], schedules: { a: '15ms' } },
    });

    await expect
      .poll(() => runs.length, { timeout: 2000 })
      .toBeGreaterThanOrEqual(2);
    expect(runs.every((name) => name === 'a')).toBe(true);
    expect(() => app.injector.get(Scheduler).trigger('b')).toThrow(
      'No job named "b"',
    );

    const off = await start([job('c')], { jobs: { enabled: false } });
    expect(off.app.injector.get(Scheduler).status()).toEqual([]);
  });

  it('records metrics and spans', async () => {
    const spans: FinishedSpan[] = [];
    const { app } = await start(
      [{ name: 'report', schedule: '@yearly', run: () => undefined }],
      {},
      [
        provideMetrics({ processMetrics: false }),
        provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
      ],
    );

    await app.injector.get(Scheduler).trigger('report');

    expect(await app.injector.get(MetricsRegistry).render()).toContain(
      'job_duration_seconds_count{job="report",outcome="success"} 1',
    );
    expect(spans[0]).toMatchObject({
      name: 'job report',
      kind: 'consumer',
      attributes: { 'job.name': 'report' },
    });
  });

  it('rejects duplicate names and invalid schedules', async () => {
    const job: JobDefinition = {
      name: 'dup',
      schedule: '@daily',
      run: () => undefined,
    };
    await expect(start([job, job])).rejects.toThrow('Two jobs are named "dup"');
    await expect(
      start([{ name: 'bad', schedule: 'every day', run: () => undefined }]),
    ).rejects.toThrow('Invalid cron expression "every day"');
  });

  it('skips missed runs when the process stalls, instead of replaying them', async () => {
    let runs = 0;
    await start([
      {
        name: 'tick',
        schedule: { every: '50ms' },
        run: () => void (runs += 1),
      },
    ]);

    const until = Date.now() + 600; // a long GC pause or a suspended VM
    while (Date.now() < until) {
      // block the event loop
    }
    const before = runs;
    await sleep(40);

    expect(runs - before).toBeLessThanOrEqual(1);
  });

  it('fails startup on an invalid timeout, and on a schedule that is a bare number', async () => {
    await expect(
      start([
        {
          name: 'bad-timeout',
          schedule: '1h',
          timeout: '5 min',
          run: () => undefined,
        },
      ]),
    ).rejects.toThrow('Job "bad-timeout" has an invalid timeout "5 min"');
    await expect(
      start([{ name: 'bare', schedule: '30', run: () => undefined }]),
    ).rejects.toThrow('expected 5 fields');
  });

  it('warns about config for jobs that do not exist', async () => {
    const { logs } = await start(
      [{ name: 'real', schedule: '1h', run: () => undefined }],
      { jobs: { disabled: ['typo'], schedules: { other: '5m' } } },
    );
    const warnings = logs.filter(
      (record) =>
        record.message === 'The jobs config names a job that does not exist',
    );
    expect(warnings.map((record) => record.fields['job'])).toEqual([
      'typo',
      'other',
    ]);
  });

  it('refuses to trigger a job after the scheduler stopped', async () => {
    const { app } = await start([
      { name: 'manual', schedule: '1h', run: () => undefined },
    ]);
    const scheduler = app.injector.get(Scheduler);
    await scheduler.stop();

    await expect(scheduler.trigger('manual')).rejects.toThrow(
      'the scheduler has stopped',
    );
  });

  describe('exclusive jobs', () => {
    /** Stands in for a shared lock: one holder per job, as across replicas. */
    function fakeLock(): JobLock & {
      held: Set<string>;
      calls: [string, Date][];
      releases: number;
    } {
      const held = new Set<string>();
      const lock = {
        held,
        calls: [] as [string, Date][],
        releases: 0,
        acquire: (job: string, scheduledAt: Date) => {
          lock.calls.push([job, scheduledAt]);
          if (held.has(job)) {
            return Promise.resolve(undefined);
          }
          held.add(job);
          return Promise.resolve({
            release: () => {
              held.delete(job);
              lock.releases += 1;
              return Promise.resolve();
            },
          });
        },
      };
      return lock;
    }

    it('needs a JOB_LOCK', async () => {
      await expect(
        start([
          {
            name: 'report',
            schedule: '1h',
            exclusive: true,
            run: () => undefined,
          },
        ]),
      ).rejects.toThrow('Job "report" is exclusive, which needs a JOB_LOCK');
    });

    it('takes the lock for the scheduled time and releases it, even on failure', async () => {
      const lock = fakeLock();
      let runs = 0;
      const { app } = await start(
        [
          {
            name: 'report',
            schedule: '1h',
            exclusive: true,
            run: () => {
              runs += 1;
              expect(lock.held.has('report')).toBe(true);
              throw new Error('boom');
            },
          },
        ],
        {},
        [provide(JOB_LOCK, { useValue: lock })],
      );

      await app.injector.get(Scheduler).trigger('report');

      expect(runs).toBe(1);
      expect(lock.calls).toEqual([['report', expect.any(Date)]]);
      expect(lock.releases).toBe(1);
      expect(lock.held.size).toBe(0);
      expect(app.injector.get(Scheduler).status()[0]?.lastOutcome).toBe(
        'failure',
      );
    });

    it('skips the run when another instance holds the lock', async () => {
      const lock = fakeLock();
      lock.held.add('report');
      let runs = 0;
      const { app, logs } = await start(
        [
          {
            name: 'report',
            schedule: '1h',
            exclusive: true,
            run: () => {
              runs += 1;
            },
          },
          { name: 'other', schedule: '1h', run: () => undefined },
        ],
        {},
        [
          provide(JOB_LOCK, { useValue: lock }),
          provideMetrics({ processMetrics: false }),
        ],
      );
      const scheduler = app.injector.get(Scheduler);

      await scheduler.trigger('report');
      await scheduler.trigger('other');

      expect(runs).toBe(0);
      expect(lock.releases).toBe(0);
      // Only exclusive jobs use the lock.
      expect(lock.calls.map(([job]) => job)).toEqual(['report']);
      expect(scheduler.status()[0]?.lastOutcome).toBe('skipped');
      expect(
        logs.some(
          (record) =>
            record.message === 'Skipped a run: another instance is running it',
        ),
      ).toBe(true);
      const text = await app.injector.get(MetricsRegistry).render();
      expect(text).toContain('job_runs_locked_total{job="report"} 1');
      expect(text).not.toMatch(/job_duration_seconds_count\{job="report"/);
    });
  });
});
