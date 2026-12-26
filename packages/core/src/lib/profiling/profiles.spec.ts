import { setTimeout as sleep } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import { recordCpuProfile, recordHeapProfile } from '../../index.js';

function spinForProfile(ms: number): number {
  const end = performance.now() + ms;
  let turns = 0;
  while (performance.now() < end) {
    turns += 1;
  }
  return turns;
}

function allocateForProfile(): object[] {
  return Array.from({ length: 200_000 }, (_, id) => ({ id, text: `${id}` }));
}

describe('profiles', () => {
  it('records what the time is spent on', async () => {
    const recording = recordCpuProfile({ duration: '150ms' });
    await sleep(20);
    spinForProfile(80);
    const { nodes, samples = [] } = await recording;
    const busy = nodes.find(
      ({ callFrame }) => callFrame.functionName === 'spinForProfile',
    );
    expect(busy?.callFrame.url).toContain('profiles.spec.ts');
    expect(samples.length).toBeGreaterThan(10);
  });

  it.skipIf(process.versions['bun'] !== undefined)(
    'records what allocates memory, until it is stopped',
    async () => {
      const controller = new AbortController();
      const recording = recordHeapProfile({
        duration: '1h',
        signal: controller.signal,
      });
      await sleep(20);
      const kept = allocateForProfile();
      controller.abort();
      const { head } = await recording;
      expect(JSON.stringify(head)).toContain('allocateForProfile');
      expect(kept).toHaveLength(200_000);
    },
  );
});
