import {
  type Histogram,
  inject,
  type Logger,
  MetricsRegistry,
} from '@tessellation/core';

export interface FinishedQuery {
  readonly database: string;
  readonly operation: string;
  readonly text: string;
  readonly outcome: 'success' | 'error' | 'interrupted';
  readonly durationMs: number;
}

export class QueryLog {
  private readonly durations: Histogram = inject(MetricsRegistry).histogram(
    'db_query_duration_seconds',
    'Database query duration in seconds, by operation.',
    { labels: ['database', 'operation', 'outcome'], unit: 's' },
  );

  constructor(
    private readonly log: Logger,
    private readonly slowQuery: number,
  ) {}

  finished(query: FinishedQuery): void {
    const { database, operation, text, outcome, durationMs } = query;
    this.durations.observe(durationMs / 1000, { database, operation, outcome });
    if (durationMs >= this.slowQuery) {
      this.log.warn('Slow query', {
        durationMs: Math.round(durationMs),
        operation,
        query: text,
      });
    }
  }
}
