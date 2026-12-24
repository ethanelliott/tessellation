import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HealthServerResponse } from '../health/health-server.js';
import { combinedAnswer, mergeMetrics } from './combined-probes.js';
import { SupervisedProcess } from './supervised-process.js';
import { type Child, Supervisor } from './supervisor.js';

class FakeProcess implements Child {
  readonly pid = 1;
  readonly inside: SupervisedProcess;
  killed = false;
  hung = false;
  private readonly exited: ((
    code: number | null,
    signal: string | null,
  ) => void)[] = [];
  private readonly toParent: ((message: unknown) => void)[] = [];
  private readonly toChild: ((message: unknown) => void)[] = [];

  constructor(readonly number: number) {
    this.inside = new SupervisedProcess(number, {
      send: (message) => {
        for (const receive of this.toParent) {
          receive(message);
        }
      },
      onMessage: (receive) => {
        this.toChild.push(receive);
      },
      disconnect: () => undefined,
    });
    this.inside.onStop(() => this.exit(0));
  }

  send(message: object): void {
    if (!this.hung) {
      for (const receive of this.toChild) {
        receive(message);
      }
    }
  }

  kill(): void {
    this.killed = true;
    this.exit(null, 'SIGKILL');
  }

  onMessage(receive: (message: unknown) => void): void {
    this.toParent.push(receive);
  }

  onExit(exited: (code: number | null, signal: string | null) => void): void {
    this.exited.push(exited);
  }

  exit(code: number | null, signal: string | null = null): void {
    for (const exited of this.exited.splice(0)) {
      exited(code, signal);
    }
  }
}

function supervise(count: number): {
  supervisor: Supervisor;
  forked: FakeProcess[];
  code: Promise<number>;
} {
  const forked: FakeProcess[] = [];
  const supervisor = new Supervisor({
    count,
    fork: (number) => {
      const child = new FakeProcess(number);
      forked.push(child);
      return child;
    },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    stopTimeout: 1000,
  });
  return { supervisor, forked, code: supervisor.run() };
}

function startAll(forked: readonly FakeProcess[]): void {
  for (const { inside } of forked) {
    inside.started();
  }
}

const numbers = (forked: readonly FakeProcess[]): number[] =>
  forked.map(({ number }) => number);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Supervisor', () => {
  it('starts the first process alone, then the others', async () => {
    const { supervisor, forked, code } = supervise(3);
    expect(numbers(forked)).toEqual([1]);

    startAll(forked);
    expect(numbers(forked)).toEqual([1, 2, 3]);

    supervisor.stop();
    expect(await code).toBe(0);
  });

  it('gives up when the first process does not start', async () => {
    const { forked, code } = supervise(3);

    forked[0]?.exit(1);

    expect(await code).toBe(1);
    expect(forked).toHaveLength(1);
  });

  it('replaces a process that exits, waiting longer each time', async () => {
    const { supervisor, forked, code } = supervise(2);
    startAll(forked);

    forked[1]?.exit(1);
    vi.advanceTimersByTime(99);
    expect(forked).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(numbers(forked)).toEqual([1, 2, 2]);

    forked[2]?.exit(1);
    vi.advanceTimersByTime(199);
    expect(forked).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(forked).toHaveLength(4);

    vi.advanceTimersByTime(61_000);
    forked[3]?.exit(1);
    vi.advanceTimersByTime(100);
    expect(forked).toHaveLength(5);

    supervisor.stop();
    expect(await code).toBe(0);
  });

  it('does not replace processes while stopping, and stops late starters', async () => {
    const { supervisor, forked, code } = supervise(2);
    startAll(forked);
    forked[1]?.exit(1);

    supervisor.stop();
    vi.advanceTimersByTime(60_000);

    expect(await code).toBe(0);
    expect(forked).toHaveLength(2);
  });

  it('kills a process that does not stop in time', async () => {
    const { supervisor, forked, code } = supervise(2);
    startAll(forked);
    forked[1].hung = true;

    supervisor.stop();
    vi.advanceTimersByTime(1000);

    expect(await code).toBe(1);
    expect(forked.map(({ killed }) => killed)).toEqual([false, true]);
  });

  it('passes topic messages to the other processes', () => {
    const { forked } = supervise(3);
    startAll(forked);
    const heard: string[] = [];
    const backends = forked.map(({ inside, number }) => {
      const topics = inside.topics();
      topics.subscribe('news', (message) => heard.push(`${number} ${message}`));
      return topics;
    });

    backends[1]?.publish('news', 'hi');

    expect(heard).toEqual(['1 hi', '3 hi']);
  });
});

describe('combined probes', () => {
  const paths = { livenessPath: '/livez', readinessPath: '/readyz' };
  const report = (status: 'up' | 'down'): HealthServerResponse => ({
    status: status === 'up' ? 200 : 503,
    contentType: 'application/json',
    body: JSON.stringify({ status }),
  });

  function answering(
    first: HealthServerResponse,
    second: HealthServerResponse,
  ): { supervisor: Supervisor; forked: FakeProcess[] } {
    const { supervisor, forked } = supervise(2);
    startAll(forked);
    forked[0]?.inside.onAsk(() => Promise.resolve(first));
    forked[1]?.inside.onAsk(() => Promise.resolve(second));
    return { supervisor, forked };
  }

  it('is ready while any process is, and alive while all are', async () => {
    const { supervisor } = answering(report('up'), report('down'));

    const ready = await combinedAnswer('/readyz', paths, supervisor);
    const alive = await combinedAnswer('/livez', paths, supervisor);

    expect(ready?.status).toBe(200);
    expect(alive?.status).toBe(503);
    expect(JSON.parse(alive?.body ?? '')).toEqual({
      status: 'down',
      processes: { 1: { status: 'up' }, 2: { status: 'down' } },
    });
  });

  it('is not ready before a process has started', async () => {
    const { supervisor } = supervise(2);

    expect((await combinedAnswer('/readyz', paths, supervisor))?.status).toBe(
      503,
    );
    expect((await combinedAnswer('/livez', paths, supervisor))?.status).toBe(
      200,
    );
  });

  it('counts a process that does not answer as down', async () => {
    const { supervisor, forked } = answering(report('up'), report('up'));
    forked[0].hung = true;

    const alive = combinedAnswer('/livez', paths, supervisor);
    await vi.advanceTimersByTimeAsync(5000);

    expect(JSON.parse((await alive)?.body ?? '')).toMatchObject({
      status: 'down',
      processes: { 1: { error: 'Process 1 did not answer.' } },
    });
  });

  it('puts the series of every process under one description', () => {
    const metrics = (process: number): string =>
      [
        '# HELP hits_total Hits.',
        '# TYPE hits_total counter',
        `hits_total{process="${process}"} ${process}`,
        '# HELP heap Heap.',
        '# TYPE heap gauge',
        `heap{process="${process}"} 5`,
        '',
      ].join('\n');

    expect(mergeMetrics([metrics(1), metrics(2)])).toBe(
      [
        '# HELP hits_total Hits.',
        '# TYPE hits_total counter',
        'hits_total{process="1"} 1',
        'hits_total{process="2"} 2',
        '# HELP heap Heap.',
        '# TYPE heap gauge',
        'heap{process="1"} 5',
        'heap{process="2"} 5',
        '',
      ].join('\n'),
    );
  });

  it('answers 404 for a path no process serves', async () => {
    const { supervisor, forked } = supervise(2);
    startAll(forked);

    expect(await combinedAnswer('/x', paths, supervisor)).toBeUndefined();
  });
});
