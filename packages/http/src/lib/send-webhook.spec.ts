import { PrivateAddressError, publicFetch } from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import {
  createWebhookSecret,
  HttpServer,
  provideHttp,
  provideRoutes,
  reply,
  routes,
  sendWebhook,
  verifyWebhook,
  type WebhookEndpoint,
} from '../index.js';

const fetch = publicFetch({ allow: ['127.0.0.1'] });
const secret = createWebhookSecret();

async function receiver(): Promise<{
  readonly at: (path: string) => WebhookEndpoint;
  readonly received: unknown[];
}> {
  const received: unknown[] = [];
  const app = await createTestApplication({
    config: { http: { transport: 'node', port: 0, host: '127.0.0.1' } },
    providers: [
      provideHttp(),
      provideRoutes(
        routes('/', (r) => [
          r.post('/hook', {
            middleware: [verifyWebhook({ secret })],
            body: z.unknown(),
            handler: ({ body, request }) => {
              received.push([request.header('webhook-id'), body]);
            },
          }),
          r.post('/gone', { handler: () => reply(410, undefined) }),
          r.post('/moved', {
            handler: () => reply(302, undefined, { location: '/hook' }),
          }),
          r.post('/slow', {
            handler: () =>
              new Promise<void>((resolve) => setTimeout(resolve, 300)),
          }),
        ]),
      ),
    ],
  });
  onTestFinished(() => app.stop());
  const { port } = app.injector.get(HttpServer);
  return {
    received,
    at: (path) => ({ url: `http://127.0.0.1:${port}${path}`, secret }),
  };
}

const event = {
  id: 'evt_1',
  type: 'order.paid',
  data: { orderId: 7 },
  timestamp: new Date(0),
};

describe('sendWebhook()', () => {
  it('sends what verifyWebhook() accepts', async () => {
    const { at, received } = await receiver();
    await sendWebhook(at('/hook'), event, { fetch });
    expect(received).toEqual([
      [
        'evt_1',
        {
          type: 'order.paid',
          timestamp: '1970-01-01T00:00:00.000Z',
          data: { orderId: 7 },
        },
      ],
    ]);
  });

  it('throws unless the receiver took it', async () => {
    const { at, received } = await receiver();
    await expect(
      sendWebhook(at('/gone'), event, { fetch }),
    ).rejects.toMatchObject({ status: 410, gone: true });
    await expect(
      sendWebhook(at('/moved'), event, { fetch }),
    ).rejects.toMatchObject({ status: 302, gone: false });
    await expect(
      sendWebhook(at('/slow'), event, { fetch, timeout: '30ms' }),
    ).rejects.toThrow("didn't answer in time");
    expect(received).toEqual([]);
  });

  it('refuses a URL in a private network', async () => {
    const { at } = await receiver();
    await expect(sendWebhook(at('/hook'), event)).rejects.toMatchObject({
      name: 'WebhookDeliveryError',
      cause: expect.any(PrivateAddressError) as unknown,
    });
  });
});
