import { Logger } from '@tessellation/core';
import { randomHex } from '@tessellation/core/integration';
import { createTestApplication } from '@tessellation/core/testing';
import {
  afterEach,
  describe,
  expect,
  it,
  inject as provided,
  vi,
} from 'vitest';

import { Listener } from './listener.js';

const connectionString = provided('postgresUrl');
const warnings: Error[] = [];

function warned(warning: Error): void {
  warnings.push(warning);
}

afterEach(() => {
  process.off('warning', warned);
  warnings.length = 0;
});

describe('Listener', () => {
  it('gives its connection one query at a time', async () => {
    process.on('warning', warned);
    await using app = await createTestApplication({ providers: [] });
    await using listener = new Listener(
      { connectionString },
      app.injector.get(Logger),
    );
    const prefix = `test-${randomHex(6)}`;
    const channels = ['one', 'two', 'three', 'four'].map(
      (name) => `${prefix}-${name}`,
    );
    const received: string[] = [];
    await listener.notify([{ channel: prefix, payload: 'connected' }]);

    for (const channel of channels) {
      listener.subscribe({
        channel,
        receive: (payload) => received.push(payload),
      });
    }
    await Promise.all(
      channels.map((channel) =>
        listener.notify([{ channel, payload: channel }]),
      ),
    );

    await vi.waitFor(() => {
      expect(received).toEqual(channels);
    });
    expect(warnings).toEqual([]);
  });
});
