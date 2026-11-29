import { describe, expect, it } from 'vitest';

import { AsyncContext } from '../../index.js';

describe('AsyncContext', () => {
  const Tenant = new AsyncContext<{ id: string }>('tenant');

  it('provides a value across awaits and timers, inside run() only', async () => {
    const seen: (string | undefined)[] = [];

    await Tenant.run({ id: 'acme' }, async () => {
      seen.push(Tenant.get()?.id);
      await Promise.resolve();
      seen.push(Tenant.require().id);
      await new Promise<void>((resolve) =>
        setTimeout(() => {
          seen.push(Tenant.get()?.id);
          resolve();
        }, 1),
      );
    });
    seen.push(Tenant.get()?.id);

    expect(seen).toEqual(['acme', 'acme', 'acme', undefined]);
  });

  it('keeps concurrent runs apart and lets nested runs shadow', async () => {
    const read = (id: string) =>
      Tenant.run({ id }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return Tenant.run(
          { id: `${id}-inner` },
          () => `${Tenant.require().id}`,
        );
      });

    expect(await Promise.all([read('a'), read('b')])).toEqual([
      'a-inner',
      'b-inner',
    ]);
  });

  it('explains where require() failed', () => {
    expect(() => Tenant.require()).toThrow(
      'No tenant is available here: this code is not running inside tenant.run().',
    );
  });
});
