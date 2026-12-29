import type { MetricsRegistry } from '../metrics/registry.js';
import type { ConnectionState } from './connection.js';

interface Counted {
  readonly metricLabel: string;
  readonly status: { readonly state: ConnectionState };
}

interface LabelCounts {
  connections: number;
  drops: number;
}

export class ConnectionMetrics {
  private readonly counts = new Map<string, LabelCounts>();

  constructor(registry: MetricsRegistry, connections: Iterable<Counted>) {
    const labels = ['connection'];
    const up = registry.gauge(
      'connection_up',
      'Whether a connection is up (1) or not (0). Of connections that share a label, how many are up.',
      { labels },
    );
    const lost = registry.counter(
      'connection_drops_total',
      'Times a connection that was up was lost.',
      { labels },
    );
    registry.collectTogether([up, lost], () => {
      up.reset();
      lost.reset();
      for (const { metricLabel, status } of connections) {
        if (status.state !== 'stopped') {
          up.inc({ connection: metricLabel }, status.state === 'up' ? 1 : 0);
        }
      }
      for (const [connection, { drops }] of this.counts) {
        lost.set(drops, { connection });
      }
    });
  }

  started(metricLabel: string): void {
    this.countsOf(metricLabel).connections += 1;
  }

  dropped(metricLabel: string): void {
    this.countsOf(metricLabel).drops += 1;
  }

  forgotten(metricLabel: string): void {
    const counts = this.countsOf(metricLabel);
    counts.connections -= 1;
    if (counts.connections === 0) {
      this.counts.delete(metricLabel);
    }
  }

  private countsOf(metricLabel: string): LabelCounts {
    const counts = this.counts.get(metricLabel) ?? { connections: 0, drops: 0 };
    this.counts.set(metricLabel, counts);
    return counts;
  }
}
