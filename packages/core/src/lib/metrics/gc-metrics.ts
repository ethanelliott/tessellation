import {
  constants,
  type PerformanceEntry,
  PerformanceObserver,
} from 'node:perf_hooks';

import type { Histogram } from './metrics.js';
import type { MetricsRegistry } from './registry.js';

const KINDS = new Map([
  [constants.NODE_PERFORMANCE_GC_MAJOR, 'major'],
  [constants.NODE_PERFORMANCE_GC_INCREMENTAL, 'incremental'],
  [constants.NODE_PERFORMANCE_GC_WEAKCB, 'weakcb'],
]);

interface Collection extends PerformanceEntry {
  readonly detail: { readonly kind: number };
}

export function registerGarbageCollection(
  registry: MetricsRegistry,
): () => void {
  if (!PerformanceObserver.supportedEntryTypes.includes('gc')) {
    return () => undefined;
  }
  const durations = registry.histogram(
    'nodejs_gc_duration_seconds',
    'Garbage collection time by kind: major, minor, incremental or weakcb.',
    {
      unit: 's',
      labels: ['kind'],
      buckets: [0.001, 0.01, 0.1, 1, 2, 5],
    },
  );
  const observer = new PerformanceObserver((list) =>
    record(durations, list.getEntries().filter(isCollection)),
  );
  observer.observe({ entryTypes: ['gc'] });
  return () => observer.disconnect();
}

function isCollection(entry: PerformanceEntry): entry is Collection {
  return entry.entryType === 'gc';
}

function record(
  durations: Histogram,
  collections: readonly Collection[],
): void {
  for (const { detail, duration } of collections) {
    const kind = KINDS.get(detail.kind) ?? 'minor';
    durations.observe(duration / 1000, { kind });
  }
}
