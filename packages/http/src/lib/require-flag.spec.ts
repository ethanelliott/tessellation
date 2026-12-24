import { defineFlags, provideFlags } from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, it } from 'vitest';

import {
  apiKeyAuth,
  HttpServer,
  provideAuth,
  provideHttp,
  provideRoutes,
  requireFlag,
  routes,
} from '../index.js';

const flags = defineFlags({ assistant: { for: ['ada', 'acme'] }, chat: false });

describe('requireFlag()', () => {
  it('hides a route from those the flag is off for', async () => {
    await using app = await createTestApplication({
      providers: [
        provideFlags(flags),
        provideAuth(
          apiKeyAuth({
            keys: { ada: 'key-for-ada-0001', bob: 'key-for-bob-0001' },
          }),
        ),
        provideRoutes(
          routes('/', (r) => [
            r.get('/assistant', {
              middleware: [requireFlag(flags, 'assistant')],
              handler: () => 'Hello',
            }),
            r.get('/tenant', {
              middleware: [requireFlag(flags, 'assistant', () => 'acme')],
              handler: () => flags.all(),
            }),
          ]),
        ),
        provideHttp(),
      ],
    });
    const get = (
      path: string,
      key?: string,
    ): ReturnType<HttpServer['request']> =>
      app.injector.get(HttpServer).request({
        path,
        headers:
          key === undefined ? {} : { 'x-api-key': `key-for-${key}-0001` },
      });

    expect((await get('/assistant', 'ada')).status).toBe(200);
    expect((await get('/assistant', 'bob')).status).toBe(404);
    expect((await get('/assistant')).status).toBe(404);
    expect((await get('/tenant', 'bob')).json()).toEqual({
      assistant: false,
      chat: false,
    });
  });

  it('takes only flags that exist', () => {
    // @ts-expect-error There is no such flag.
    expect(requireFlag(flags, 'asistant')).toBeTypeOf('function');
  });
});
