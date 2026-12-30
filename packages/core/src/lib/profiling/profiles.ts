import type { HeapProfiler, Profiler } from 'node:inspector';
import { Session } from 'node:inspector/promises';
import { setTimeout as sleep } from 'node:timers/promises';

import { currentSignal } from '../async/interruptible.js';
import { type Duration, toMilliseconds } from '../config/settings-schema.js';

/** Where the time went, as Chrome DevTools reads it from a `.cpuprofile` file. */
export type CpuProfile = Profiler.Profile;

/** What allocated the memory in use, as Chrome DevTools reads it from a `.heapprofile` file. */
export type HeapProfile = HeapProfiler.SamplingHeapProfile;

export interface ProfileOptions {
  /** How long to record. Defaults to `10s`. */
  duration?: Duration;
  /** Stops recording early, keeping what was recorded. */
  signal?: AbortSignal;
}

/**
 * Records what the application spends its time on, while it runs. That slows
 * it by a few percent. Save the result as JSON in a `.cpuprofile` file, and open
 * it in the Performance panel of Chrome DevTools or in VS Code.
 *
 * ```ts
 * const profile = await recordCpuProfile({ duration: '10s' });
 * await writeFile('slow.cpuprofile', JSON.stringify(profile));
 * ```
 */
export async function recordCpuProfile(
  options: ProfileOptions = {},
): Promise<CpuProfile> {
  return inSession(async (session) => {
    await session.post('Profiler.enable');
    await session.post('Profiler.start');
    await recording(options, 'recordCpuProfile()');
    const { profile } = await session.post('Profiler.stop');
    return profile;
  });
}

/**
 * Records which functions allocate memory that is still in use when it ends,
 * by sampling, which costs little. Save the result as JSON in a `.heapprofile`
 * file, and open it in the Memory panel of Chrome DevTools or in VS Code. Bun
 * can't record one.
 */
export async function recordHeapProfile(
  options: ProfileOptions = {},
): Promise<HeapProfile> {
  return inSession(async (session) => {
    await session.post('HeapProfiler.startSampling');
    await recording(options, 'recordHeapProfile()');
    const { profile } = await session.post('HeapProfiler.stopSampling');
    return profile;
  });
}

async function inSession<R>(
  work: (session: Session) => Promise<R>,
): Promise<R> {
  const session = new Session();
  session.connect();
  try {
    return await work(session);
  } finally {
    session.disconnect();
  }
}

async function recording(
  { duration = '10s', signal: own }: ProfileOptions,
  name: string,
): Promise<void> {
  const ms = toMilliseconds(duration, `${name} duration`);
  const signal = currentSignal(own);
  if (signal === undefined) {
    await sleep(ms);
    return;
  }
  try {
    await sleep(ms, undefined, { signal });
  } catch (error) {
    if (!signal.aborted) {
      throw error;
    }
  }
}
