import { monitorEventLoopDelay } from 'node:perf_hooks';
import { getHeapStatistics } from 'node:v8';

import type { Counter, Logger, MetricsRegistry } from '@tessellation/core';

import type { HttpSettings } from './config.js';
import { documentErrors } from './documented-errors.js';
import { serviceUnavailable } from './errors.js';
import { errorReply } from './problem-details.js';
import type { Middleware } from './routes.js';

type LoadSheddingSettings = HttpSettings['loadShedding'];

type OverloadReason = 'event_loop_delay' | 'heap_used' | 'rss';

export interface Overload {
  readonly reason: OverloadReason;
  readonly value: number;
  readonly limit: number;
}

interface LoadSample {
  readonly eventLoopDelay: number;
  readonly heapUsed: number;
  readonly rss: number;
}

interface LoadLimits {
  readonly eventLoopDelay: number;
  readonly heapUsed: number;
  readonly rss: number;
}

const RESOLUTION = 10;
const HEAP_SHARE = 0.9;

const LABELS: Readonly<Record<OverloadReason, string>> = {
  event_loop_delay: 'event loop delay',
  heap_used: 'heap used',
  rss: 'resident memory',
};

function limitsOf(settings: LoadSheddingSettings): LoadLimits {
  return {
    eventLoopDelay: settings.maxEventLoopDelay,
    heapUsed:
      settings.maxHeapUsed ??
      Math.floor(getHeapStatistics().heap_size_limit * HEAP_SHARE),
    rss: settings.maxRss,
  };
}

export function overloadOf(
  sample: LoadSample,
  limits: LoadLimits,
): Overload | undefined {
  const measures: [OverloadReason, number, number][] = [
    ['event_loop_delay', sample.eventLoopDelay, limits.eventLoopDelay],
    ['heap_used', sample.heapUsed, limits.heapUsed],
    ['rss', sample.rss, limits.rss],
  ];
  const found = measures.find(([, value, limit]) => limit > 0 && value > limit);
  return found === undefined
    ? undefined
    : { reason: found[0], value: found[1], limit: found[2] };
}

export function describeOverload(overload: Overload): string {
  const amount =
    overload.reason === 'event_loop_delay' ? milliseconds : mebibytes;
  return `${LABELS[overload.reason]} ${amount(overload.value)} over ${amount(overload.limit)}`;
}

function milliseconds(value: number): string {
  return `${String(Math.round(value))}ms`;
}

function mebibytes(value: number): string {
  return `${String(Math.round(value / 1024 ** 2))}MiB`;
}

interface MonitorOptions {
  readonly interval: number;
  readonly logger: Logger;
}

/** Samples event-loop delay and memory, and holds the overload the last sample found. */
class LoadMonitor {
  private readonly histogram = monitorEventLoopDelay({
    resolution: RESOLUTION,
  });
  private timer: NodeJS.Timeout | undefined;
  private overload: Overload | undefined;
  private since = 0;
  private sampledAt = 0;
  private shed = 0;

  constructor(
    private readonly limits: LoadLimits,
    private readonly options: MonitorOptions,
  ) {}

  get current(): Overload | undefined {
    return this.overload;
  }

  start(): void {
    if (this.timer !== undefined) {
      return;
    }
    this.histogram.enable();
    this.sampledAt = performance.now();
    this.timer = setInterval(() => {
      this.record(this.read());
    }, this.options.interval).unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.histogram.disable();
  }

  countShed(): void {
    this.shed += 1;
  }

  record(sample: LoadSample): void {
    const next = overloadOf(sample, this.limits);
    const { logger } = this.options;
    if (next !== undefined && this.overload === undefined) {
      this.since = Date.now();
      this.shed = 0;
      logger.warn('Shedding load', { overload: describeOverload(next) });
    } else if (next === undefined && this.overload !== undefined) {
      logger.info('Load is back under its limits', {
        durationMs: Date.now() - this.since,
        shed: this.shed,
      });
    }
    this.overload = next;
  }

  private read(): LoadSample {
    const memory = process.memoryUsage();
    return {
      eventLoopDelay: Math.max(0, this.readDelay()),
      heapUsed: memory.heapUsed,
      rss: memory.rss,
    };
  }

  private readDelay(): number {
    const { histogram, sampledAt } = this;
    this.sampledAt = performance.now();
    const blockedThroughout = histogram.count === 0;
    const interval = blockedThroughout
      ? this.sampledAt - sampledAt
      : histogram.mean / 1e6;
    histogram.reset();
    return interval - RESOLUTION;
  }
}

function shedLoad(
  monitor: LoadMonitor,
  retryAfter: number,
  shed: Counter,
): Middleware {
  const seconds = String(Math.max(1, Math.ceil(retryAfter / 1000)));
  return documentErrors((_, next) => {
    const overload = monitor.current;
    if (overload === undefined) {
      return next();
    }
    monitor.countShed();
    shed.inc({ reason: overload.reason });
    return errorReply(
      serviceUnavailable(
        `The server is overloaded; try again in ${seconds} seconds.`,
        { code: 'overloaded', headers: { 'retry-after': seconds } },
      ),
    );
  }, OVERLOADED);
}

const OVERLOADED = {
  503: {
    description: 'The server is overloaded and shed the request.',
    headers: {
      'Retry-After': {
        description: 'Seconds until the client may try again.',
        schema: { type: 'integer', minimum: 1 },
      },
    },
  },
};

export interface LoadShedding {
  readonly monitor: LoadMonitor;
  readonly middleware: Middleware;
  readonly readiness: boolean;
}

export function loadShedding(
  settings: LoadSheddingSettings,
  context: { logger: Logger; metrics: MetricsRegistry },
): LoadShedding | undefined {
  if (!settings.enabled) {
    return undefined;
  }
  const monitor = new LoadMonitor(limitsOf(settings), {
    interval: settings.sampleInterval,
    logger: context.logger,
  });
  const shed = context.metrics.counter(
    'http_requests_shed_total',
    'HTTP requests answered 503 because the server was overloaded, by reason.',
    { labels: ['reason'] },
  );
  return {
    monitor,
    middleware: shedLoad(monitor, settings.retryAfter, shed),
    readiness: settings.readiness,
  };
}
