import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { HttpServer, provideHttp } from '../../index.js';
import { testTransports } from '../../test-support/transports.js';
import { uwsTransport } from './uws.js';

vi.mock(import('./uws.js'), { spy: true });

const TRANSPORTS = await testTransports();
const onBun = process.versions['bun'] !== undefined;

describe('transport: auto', () => {
  it.runIf(onBun || TRANSPORTS.includes('uws'))(
    'uses the fastest transport the runtime has, without a warning',
    async () => {
      await using app = await createTestApplication({
        config: { http: { host: '127.0.0.1', port: 0, transport: 'auto' } },
        providers: [provideHttp()],
      });

      expect(app.get(HttpServer).transport).toBe(onBun ? 'bun' : 'uws');
      expect(app.logs.filter(({ level }) => level === 'warn')).toEqual([]);
    },
  );
});

describe.skipIf(onBun)('without a uWebSockets.js that loads', () => {
  const missing = Object.assign(
    new Error("Cannot find package 'uWebSockets.js' imported from uws.js"),
    { code: 'ERR_MODULE_NOT_FOUND' },
  );
  const unsupported = new Error('This Node.js version is not supported.');

  const start = async (
    transport: string,
    error: Error,
  ): Promise<TestApplication> => {
    vi.mocked(uwsTransport).mockRejectedValueOnce(error);
    return createTestApplication({
      config: { http: { host: '127.0.0.1', port: 0, transport } },
      providers: [provideHttp()],
    });
  };

  it.each([
    [missing, 'uWebSockets.js is not installed; using node:http'],
    [unsupported, 'uWebSockets.js is unavailable; using node:http'],
  ])('serves over node:http and says why: %s', async (error, warning) => {
    await using app = await start('auto', error);

    expect(app.get(HttpServer).transport).toBe('node');
    expect(app.logs.filter(({ level }) => level === 'warn')).toEqual([
      expect.objectContaining({ message: expect.stringContaining(warning) }),
    ]);
  });

  it('refuses transport: uws', async () => {
    await expect(start('uws', missing)).rejects.toThrow(
      'The uws transport needs uWebSockets.js, which is not installed.',
    );
    await expect(start('uws', unsupported)).rejects.toThrow(
      'The uws transport could not be loaded.',
    );
  });
});
