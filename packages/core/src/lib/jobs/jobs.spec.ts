import { setTimeout as sleep } from 'node:timers/promises';

import { afterEach, describe, expect, it } from 'vitest';

import {
  type Application,
  createApplication,
  type FinishedSpan,
  inject,
  InjectionToken,
  JOB_LOCK,
  type JobDefinition,
  type JobLock,
  Jobs,
  LOG_SINK,
  type LogRecord,
  MetricsRegistry,
  provide,
  provideConfigValues,
  provideJob,
  provideMetrics,
  type Provider,
  provideTracing,
  traceHeaders,
  Tracer,
  untraced,
} from '../../index.js';
import {
  type JobBackend,
  type JobRunner,
  provideJobBackend,
  type ScheduledJob,
} from '../../integration.js';
import { CronSchedule } from './cron.js';

const next = (expression: string, from: string): string =>
  new CronSchedule(expression).next(new Date(from)).toISOString();

describe('CronSchedule', () => {
  it('treats a day field starting with * as unrestricted, like Vixie cron', () => {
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
    expect(() => new CronSchedule('1/2/3 * * * *')).toThrow('bad minute');
    expect(() => new CronSchedule('1-5-7 * * * *')).toThrow('bad minute');
    expect(() => new CronSchedule('1- * * * *')).toThrow('bad minute');
  });

  it('follows a time zone, across daylight saving changes', () => {
    const paris = (from: string): string =>
      new CronSchedule('30 9 * * *', 'Europe/Paris')
        .next(new Date(from))
        .toISOString();

    expect(paris('2026-01-10T12:00:00Z')).toBe('2026-01-11T08:30:00.000Z');
    expect(paris('2026-03-28T12:00:00Z')).toBe('2026-03-29T07:30:00.000Z');
    expect(paris('2026-10-24T12:00:00Z')).toBe('2026-10-25T08:30:00.000Z');
    expect(
      new CronSchedule('0 0 1 * *', 'America/New_York')
        .next(new Date('2026-01-15T00:00:00Z'))
        .toISOString(),
    ).toBe('2026-02-01T05:00:00.000Z');
    expect(() => new CronSchedule('* * * * *', 'Mars/Olympus')).toThrow(
      'Invalid time zone "Mars/Olympus"',
    );
  });

  it.each([
    [
      'finds midnight on the day after the clocks go forward',
      ['0 0 * * 1', 'America/New_York', '2026-03-07T12:00:00Z'],
      ['2026-03-09T04:00:00.000Z', '2026-03-16T04:00:00.000Z'],
    ],
    [
      'finds midnight on the day after the clocks go back',
      ['0 0 * * 1', 'America/New_York', '2026-10-31T12:00:00Z'],
      ['2026-11-02T05:00:00.000Z', '2026-11-09T05:00:00.000Z'],
    ],
    [
      'runs a time the clocks skip as soon as they have gone forward',
      ['30 2 * * *', 'America/New_York', '2026-03-07T12:00:00Z'],
      ['2026-03-08T07:00:00.000Z', '2026-03-09T06:30:00.000Z'],
    ],
    [
      'runs a time that happens twice only once',
      ['30 1 * * *', 'America/New_York', '2026-10-31T12:00:00Z'],
      ['2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z'],
    ],
    [
      'keeps hourly schedules hourly when the clocks go back',
      ['0 * * * *', 'America/New_York', '2026-11-01T04:30:00Z'],
      [
        '2026-11-01T05:00:00.000Z',
        '2026-11-01T06:00:00.000Z',
        '2026-11-01T07:00:00.000Z',
      ],
    ],
    [
      'runs midnight schedules on a day that starts at 01:00',
      ['0 0 * * *', 'Africa/Cairo', '2026-04-23T12:00:00Z'],
      ['2026-04-23T22:00:00.000Z', '2026-04-24T21:00:00.000Z'],
    ],
  ])('%s', (_name, [expression, zone, from], expected) => {
    const schedule = new CronSchedule(expression, zone);
    let time = new Date(from);
    const runs = expected.map(() => {
      time = schedule.next(time);
      return time.toISOString();
    });

    expect(runs).toEqual(expected);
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
    expect(app.injector.get(Jobs).status()[0]).toMatchObject({
      name: 'slow',
      schedule: 'every 10ms',
    });
  });

  it('accepts timeouts longer than a timer can wait', async () => {
    const aborted: boolean[] = [];
    await start([
      {
        name: 'month',
        schedule: { cron: '@yearly' },
        runOnStart: true,
        timeout: '30d',
        run: async ({ signal }) => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          aborted.push(signal.aborted);
        },
      },
    ]);

    await expect.poll(() => aborted).toEqual([false]);
  });

  it('aborts on timeout and keeps scheduling after failures', async () => {
    const reasons: string[] = [];
    let failures = 0;
    const { logs } = await start([
      {
        name: 'timeout',
        schedule: { cron: '@yearly' },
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
        schedule: { cron: '@daily' },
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
      schedule: { cron: '@yearly' },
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
    expect(() => app.injector.get(Jobs).trigger('b')).toThrow(
      'No job named "b"',
    );

    const off = await start([job('c')], { jobs: { enabled: false } });
    expect(off.app.injector.get(Jobs).status()).toEqual([]);
  });

  it('records metrics and spans', async () => {
    const spans: FinishedSpan[] = [];
    const { app } = await start(
      [{ name: 'report', schedule: { cron: '@yearly' }, run: () => undefined }],
      {},
      [
        provideMetrics({ processMetrics: false }),
        provideTracing({ exporters: [{ export: (span) => spans.push(span) }] }),
      ],
    );

    await app.injector.get(Jobs).trigger('report');

    expect(await app.injector.get(MetricsRegistry).render()).toContain(
      'job_duration_seconds_count{job="report",outcome="success"} 1',
    );
    expect(spans[0]).toMatchObject({
      name: 'job report',
      kind: 'consumer',
      attributes: { 'job.name': 'report' },
    });
  });

  describe('trace', () => {
    async function runs(
      trace: JobDefinition['trace'],
      { fails = false, sampleRate = 1 } = {},
    ): Promise<{ spans: FinishedSpan[]; logs: string[]; told: string }> {
      const spans: FinishedSpan[] = [];
      let told = '';
      const { app, logs } = await start(
        [
          {
            name: 'scan',
            schedule: { cron: '@yearly' },
            trace,
            run: () => {
              const tracer = inject(Tracer);
              tracer.span('read', () => {
                told = traceHeaders()['traceparent'];
              });
              untraced(() => {
                tracer.span('hidden', () => undefined);
              });
              if (fails) {
                throw new Error('No sensor.');
              }
            },
          },
        ],
        { tracing: { sampleRate } },
        [
          provideTracing({
            exporters: [{ export: (span) => spans.push(span) }],
          }),
        ],
      );
      await app.injector.get(Jobs).trigger('scan');
      return { spans, logs: logs.map(({ message }) => message), told };
    }

    const names = (spans: readonly FinishedSpan[]): string[] =>
      spans.map(({ name }) => name);

    it('leaves the runs out, but not the log of a failure', async () => {
      const { spans, logs, told } = await runs(false, { fails: true });

      expect(spans).toEqual([]);
      expect(told).toMatch(/-00$/);
      expect(logs).toContain('Job failed');
    });

    it('exports the whole trace of a run that fails, and only of those', async () => {
      expect((await runs('failures')).spans).toEqual([]);

      const { spans, told } = await runs('failures', { fails: true });

      expect(names(spans)).toEqual(['read', 'job scan']);
      const [read, job] = spans;
      expect(read).toMatchObject({ parentSpanId: job.spanId, sampled: true });
      expect(job).toMatchObject({ status: 'error', sampled: true });
      expect(told).toBe(`00-${job.traceId}-${read.spanId}-00`);
    });

    it('samples the traces of failures like others', async () => {
      const { spans } = await runs('failures', { fails: true, sampleRate: 0 });
      expect(spans).toEqual([]);
    });

    it('keeps the end of a long run', async () => {
      const spans: FinishedSpan[] = [];
      const { app } = await start(
        [
          {
            name: 'import',
            schedule: { cron: '@yearly' },
            trace: 'failures',
            run: () => {
              const tracer = inject(Tracer);
              for (let row = 0; row < 2000; row += 1) {
                tracer.span(`row ${row}`, () => undefined);
              }
              throw new Error('Bad row.');
            },
          },
        ],
        {},
        [
          provideTracing({
            exporters: [{ export: (span) => spans.push(span) }],
          }),
        ],
      );

      await app.injector.get(Jobs).trigger('import');

      expect(spans).toHaveLength(1000);
      expect(names(spans.slice(-2))).toEqual(['row 1999', 'job import']);
    });
  });

  it('rejects duplicate names and invalid schedules', async () => {
    const job: JobDefinition = {
      name: 'dup',
      schedule: { cron: '@daily' },
      run: () => undefined,
    };
    await expect(start([job, job])).rejects.toThrow('Two jobs are named "dup"');
    await expect(
      start([
        { name: 'bad', schedule: { cron: 'every day' }, run: () => undefined },
      ]),
    ).rejects.toThrow('Invalid cron expression "every day"');
  });

  it('says how to write a schedule that is only text', async () => {
    const job: JobDefinition = {
      name: 'old',
      // @ts-expect-error version 2 took text
      schedule: '30s',
      run: () => undefined,
    };

    await expect(start([job])).rejects.toThrow(
      `Job "old" needs a schedule such as { cron: '0 3 * * *' } or { every: '30s' }, not "30s".`,
    );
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

    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
    const before = runs;
    await sleep(40);

    expect(runs - before).toBeLessThanOrEqual(1);
  });

  it('fails startup on an invalid timeout, and on a schedule that is a bare number', async () => {
    await expect(
      start([
        {
          name: 'bad-timeout',
          schedule: { every: '1h' },
          timeout: '5 min' as never,
          run: () => undefined,
        },
      ]),
    ).rejects.toThrow('Job "bad-timeout" has an invalid timeout "5 min"');
    await expect(
      start([{ name: 'bare', schedule: { cron: '30' }, run: () => undefined }]),
    ).rejects.toThrow('expected 5 fields');
  });

  it('warns about config for jobs that do not exist', async () => {
    const { logs } = await start(
      [{ name: 'real', schedule: { every: '1h' }, run: () => undefined }],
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
      { name: 'manual', schedule: { every: '1h' }, run: () => undefined },
    ]);
    const scheduler = app.injector.get(Jobs);
    await scheduler.stop();

    await expect(scheduler.trigger('manual')).rejects.toThrow(
      'jobs have stopped',
    );
  });

  describe('backends', () => {
    function recordingBackend(exclusive: boolean): JobBackend & {
      jobs: ScheduledJob[];
      triggered: string[];
      run: JobRunner | undefined;
    } {
      const backend = {
        exclusive,
        jobs: [] as ScheduledJob[],
        triggered: [] as string[],
        run: undefined as JobRunner | undefined,
        start: (jobs: readonly ScheduledJob[], run: JobRunner) => {
          backend.jobs.push(...jobs);
          backend.run = run;
        },
        trigger: (name: string) => {
          backend.triggered.push(name);
          return Promise.resolve();
        },
        stop: () => Promise.resolve(),
      };
      return backend;
    }

    it('hands jobs, with config applied, to the backend jobs.backend names', async () => {
      const backend = recordingBackend(true);
      let runs = 0;
      const { app } = await start(
        [
          {
            name: 'report',
            schedule: { cron: '0 3 * * *' },
            exclusive: true,
            run: () => void (runs += 1),
          },
          {
            name: 'digest',
            schedule: { cron: '0 9 * * 1', timezone: 'Europe/Paris' },
            run: () => undefined,
          },
        ],
        {
          jobs: {
            backend: 'shared',
            timezone: 'America/New_York',
            schedules: { report: '0 4 * * *' },
          },
        },
        [provideJobBackend('shared', () => backend)],
      );

      expect(backend.jobs.map((job) => [job.name, job.schedule])).toEqual([
        ['report', { cron: '0 4 * * *', timezone: 'America/New_York' }],
        ['digest', { cron: '0 9 * * 1', timezone: 'Europe/Paris' }],
      ]);
      await app.injector.get(Jobs).trigger('report');
      expect(backend.triggered).toEqual(['report']);

      await backend.run?.('report', new Date());
      expect(runs).toBe(1);
      expect(app.injector.get(Jobs).status()[0]).toMatchObject({
        name: 'report',
        schedule: '0 4 * * * (America/New_York)',
        nextRun: undefined,
        lastOutcome: 'success',
      });
    });

    it('fails startup naming the backends that are provided', async () => {
      await expect(
        start(
          [{ name: 'report', schedule: { every: '1h' }, run: () => undefined }],
          { jobs: { backend: 'bullmq' } },
        ),
      ).rejects.toThrow(
        'jobs.backend is "bullmq", which is not provided. Provided: local.',
      );
    });
  });

  describe('exclusive jobs', () => {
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
            schedule: { every: '1h' },
            exclusive: true,
            run: () => undefined,
          },
        ]),
      ).rejects.toThrow(
        'Job "report" is exclusive, which needs a backend that runs each occurrence once',
      );
    });

    it('takes the lock for the scheduled time and releases it, even on failure', async () => {
      const lock = fakeLock();
      let runs = 0;
      const { app } = await start(
        [
          {
            name: 'report',
            schedule: { every: '1h' },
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

      await app.injector.get(Jobs).trigger('report');

      expect(runs).toBe(1);
      expect(lock.calls).toEqual([['report', expect.any(Date)]]);
      expect(lock.releases).toBe(1);
      expect(lock.held.size).toBe(0);
      expect(app.injector.get(Jobs).status()[0]?.lastOutcome).toBe('failure');
    });

    it('skips the run when another instance holds the lock', async () => {
      const lock = fakeLock();
      lock.held.add('report');
      let runs = 0;
      const { app, logs } = await start(
        [
          {
            name: 'report',
            schedule: { every: '1h' },
            exclusive: true,
            run: () => {
              runs += 1;
            },
          },
          { name: 'other', schedule: { every: '1h' }, run: () => undefined },
        ],
        {},
        [
          provide(JOB_LOCK, { useValue: lock }),
          provideMetrics({ processMetrics: false }),
        ],
      );
      const scheduler = app.injector.get(Jobs);

      await scheduler.trigger('report');
      await scheduler.trigger('other');

      expect(runs).toBe(0);
      expect(lock.releases).toBe(0);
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
