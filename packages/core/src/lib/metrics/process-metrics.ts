import { monitorEventLoopDelay } from 'node:perf_hooks';

import { registerFileDescriptors } from './file-descriptor-metrics.js';
import { registerGarbageCollection } from './gc-metrics.js';
import type { MetricsRegistry } from './registry.js';

/** Registers process and runtime metrics. Returns a function that stops them. */
export function registerProcessMetrics(registry: MetricsRegistry): () => void {
  registerProcessUsage(registry);
  registerFileDescriptors(registry);
  registerHeapUsage(registry);
  const stopDelay = registerEventLoopDelay(registry);
  const stopCollections = registerGarbageCollection(registry);
  return () => {
    stopDelay();
    stopCollections();
  };
}

function registerProcessUsage(registry: MetricsRegistry): void {
  const startTime = Date.now() / 1000 - process.uptime();
  registry.counter(
    'process_cpu_seconds_total',
    'User and system CPU time spent, in seconds.',
    {
      unit: 's',
      collect: (metric) => {
        const { user, system } = process.cpuUsage();
        metric.set((user + system) / 1e6);
      },
    },
  );
  registry.counter(
    'process_cpu_user_seconds_total',
    'User CPU time spent, in seconds.',
    {
      unit: 's',
      collect: (metric) => metric.set(process.cpuUsage().user / 1e6),
    },
  );
  registry.counter(
    'process_cpu_system_seconds_total',
    'System CPU time spent, in seconds.',
    {
      unit: 's',
      collect: (metric) => metric.set(process.cpuUsage().system / 1e6),
    },
  );
  registry.gauge(
    'process_resident_memory_bytes',
    'Resident memory size, in bytes.',
    { unit: 'By', collect: (metric) => metric.set(process.memoryUsage.rss()) },
  );
  registry.gauge(
    'process_start_time_seconds',
    'Start time of the process, in Unix seconds.',
    { unit: 's', collect: (metric) => metric.set(Math.round(startTime)) },
  );
}

function registerHeapUsage(registry: MetricsRegistry): void {
  registry.gauge('nodejs_heap_size_used_bytes', 'V8 heap used, in bytes.', {
    unit: 'By',
    collect: (metric) => metric.set(process.memoryUsage().heapUsed),
  });
  registry.gauge(
    'nodejs_heap_size_total_bytes',
    'V8 heap allocated, in bytes.',
    {
      unit: 'By',
      collect: (metric) => metric.set(process.memoryUsage().heapTotal),
    },
  );
  registry.gauge('nodejs_version_info', 'Node.js version.', {
    labels: ['version'],
    collect: (metric) => metric.set(1, { version: process.version }),
  });
}

function registerEventLoopDelay(registry: MetricsRegistry): () => void {
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  registry.gauge(
    'nodejs_eventloop_delay_seconds',
    'Event loop delay since the last scrape.',
    {
      unit: 's',
      labels: ['quantile'],
      collect: (metric) => {
        for (const quantile of [0.5, 0.9, 0.99]) {
          metric.set(loop.percentile(quantile * 100) / 1e9, { quantile });
        }
        metric.set(loop.max / 1e9, { quantile: 1 });
        loop.reset();
      },
    },
  );
  return () => loop.disable();
}
