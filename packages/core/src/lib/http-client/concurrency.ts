import { inject } from '../di/inject.js';
import type { Gauge } from '../metrics/metrics.js';
import { MetricsRegistry } from '../metrics/registry.js';
import { timerDelay } from '../util/timeout.js';
import { abortReason } from '../util/timing.js';
import { durationOption } from './duration-option.js';
import { overloaded } from './failures.js';
import type { ConcurrencyOptions, PreparedRequest } from './options.js';

interface ConcurrencyLimits {
  readonly client: string;
  readonly max: number;
  readonly queue: number;
  readonly queueTimeout: number;
  readonly gauge: Gauge;
}

type Start = () => void;

export class ConcurrencyLimit {
  private running = 0;
  private readonly waiting = new Set<Start>();

  constructor(private readonly limits: ConcurrencyLimits) {
    this.report();
  }

  async run<T>(request: PreparedRequest, work: () => Promise<T>): Promise<T> {
    if (this.running < this.limits.max) {
      this.running += 1;
    } else {
      await this.turn(request);
    }
    try {
      return await work();
    } finally {
      this.release();
    }
  }

  private release(): void {
    const next = this.waiting.values().next().value;
    if (next === undefined) {
      this.running -= 1;
    } else {
      next();
    }
  }

  private async turn(request: PreparedRequest): Promise<void> {
    const { queue, queueTimeout, max } = this.limits;
    const { signal } = request.options;
    if (signal?.aborted === true) {
      throw abortReason(signal);
    }
    if (this.waiting.size >= queue) {
      throw overloaded(
        request,
        `${max} requests are out and ${queue} are waiting`,
      );
    }
    await new Promise<void>((resolve, reject) => {
      const leave = (): void => {
        this.waiting.delete(start);
        this.report();
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      };
      const start = (): void => {
        leave();
        resolve();
      };
      const abort = (): void => {
        leave();
        reject(abortReason(signal));
      };
      const timer = Number.isFinite(queueTimeout)
        ? setTimeout(() => {
            leave();
            reject(
              overloaded(
                request,
                `it waited ${queueTimeout}ms for one of ${max} requests to finish`,
              ),
            );
          }, timerDelay(queueTimeout))
        : undefined;
      signal?.addEventListener('abort', abort, { once: true });
      this.waiting.add(start);
      this.report();
    });
  }

  private report(): void {
    this.limits.gauge.set(this.waiting.size, { client: this.limits.client });
  }
}

export function concurrencyLimit(
  client: string,
  options: ConcurrencyOptions | undefined,
): ConcurrencyLimit | undefined {
  if (options === undefined) {
    return undefined;
  }
  const { max, queue = 1000, queueTimeout } = options;
  if (!Number.isInteger(max) || max < 1 || Number.isNaN(queue) || queue < 0) {
    throw new TypeError(
      `HttpClient "${client}" needs concurrency.max of 1 or more and concurrency.queue of 0 or more, not ${String(max)} and ${String(queue)}.`,
    );
  }
  return new ConcurrencyLimit({
    client,
    max,
    queue,
    queueTimeout:
      durationOption(queueTimeout, 'concurrency.queueTimeout') ?? 30_000,
    gauge: inject(MetricsRegistry).gauge(
      'http_client_waiting_requests',
      'Requests waiting for their turn because their client has as many out as it may.',
      { labels: ['client'] },
    ),
  });
}
