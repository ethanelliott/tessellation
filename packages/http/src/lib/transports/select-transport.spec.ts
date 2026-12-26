import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, it } from 'vitest';

import { HttpServer, provideHttp } from '../../index.js';
import { testTransports } from '../../test-support/transports.js';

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

      expect(app.get(HttpServer).transport).toBe(onBun ? 'node' : 'uws');
      expect(app.logs.filter(({ level }) => level === 'warn')).toEqual([]);
    },
  );
});
