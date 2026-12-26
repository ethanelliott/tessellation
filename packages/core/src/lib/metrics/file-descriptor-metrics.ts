import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';

import type { MetricsRegistry } from './registry.js';

const OPEN = '/proc/self/fd';
const LIMITS = '/proc/self/limits';
const SOFT_LIMIT = /^Max open files\s+(\d+)/m;

export function registerFileDescriptors(registry: MetricsRegistry): void {
  if (!existsSync(OPEN) || !existsSync(LIMITS)) {
    return;
  }
  registry.gauge('process_open_fds', 'Open file descriptors.', {
    collect: async (metric) => metric.set(await countOpen()),
  });
  registry.gauge(
    'process_max_fds',
    'The most file descriptors the process may open.',
    { collect: async (metric) => metric.set(await softLimit()) },
  );
}

async function countOpen(): Promise<number> {
  const descriptors = await readdir(OPEN);
  const ownListing = 1;
  return descriptors.length - ownListing;
}

async function softLimit(): Promise<number> {
  const limit = SOFT_LIMIT.exec(await readFile(LIMITS, 'utf8'))?.[1];
  return limit === undefined ? Number.POSITIVE_INFINITY : Number(limit);
}
