import { setTimeout as sleep } from 'node:timers/promises';

import { onStart } from '../application/hooks.js';
import { type Duration, toMilliseconds } from '../config/settings-schema.js';
import { inject, runInInjectionContext } from '../di/inject.js';
import { Injector } from '../di/injector.js';
import type { Provider } from '../di/provider.js';
import { Logger } from '../logging/logger.js';
import { Locks } from './locks.js';

/** Work that one instance does for as long as it runs. */
export interface LeaderTask {
  /** Names the task in logs, and its lock. */
  readonly name: string;
  /**
   * Runs in the injection context until `signal` aborts: when the application
   * stops, or when its lock is lost and another instance may take over. If it
   * ends before that, or fails, an instance runs it again after `retry`.
   */
  readonly run: (context: { readonly signal: AbortSignal }) => Promise<void>;
  /** How long an instance waits before it tries to take over. Defaults to 5s. */
  readonly retry?: Duration;
}

/**
 * Keeps `run` running on one instance at a time, such as to listen to a
 * service that allows one connection. When that instance stops, another takes
 * over. Needs `provideLocks()`, with a shared `locks.backend`.
 *
 * ```ts
 * provideLeaderTask({
 *   name: 'price-feed',
 *   run: ({ signal }) => inject(PriceFeed).follow({ signal }),
 * })
 * ```
 */
export function provideLeaderTask(task: LeaderTask): Provider {
  const retryMs = toMilliseconds(
    task.retry ?? '5s',
    `provideLeaderTask() "${task.name}" retry`,
  );
  return onStart(
    () => {
      const stopping = new AbortController();
      const following = follow(task, retryMs, stopping.signal);
      return async () => {
        stopping.abort();
        await following;
      };
    },
    { commands: false },
  );
}

async function follow(
  task: LeaderTask,
  retryMs: number,
  stopping: AbortSignal,
): Promise<void> {
  const locks = inject(Locks);
  const injector = inject(Injector);
  const log = inject(Logger).child('leader');
  const lead = async (lost: AbortSignal): Promise<void> => {
    log.info('Leading', { task: task.name });
    await runInInjectionContext(injector, () =>
      task.run({ signal: AbortSignal.any([stopping, lost]) }),
    );
  };

  while (!stopping.aborted) {
    await locks.tryRun(`leader:${task.name}`, lead).catch((error: unknown) => {
      if (!stopping.aborted) {
        log.error('A leader task failed', { task: task.name, err: error });
      }
    });
    await pause(retryMs, stopping);
  }
}

async function pause(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await sleep(ms * (0.5 + Math.random() / 2), undefined, { signal });
  } catch (error) {
    if (!signal.aborted) {
      throw error;
    }
  }
}
