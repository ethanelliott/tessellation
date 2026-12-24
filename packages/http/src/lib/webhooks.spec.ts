import { createHmac } from 'node:crypto';

import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  createWebhookSecret,
  HttpServer,
  idempotent,
  type Middleware,
  provideHttp,
  provideRoutes,
  routes,
  signWebhook,
  verifyWebhook,
} from '../index.js';

const apps: Application[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

type Deliver = (
  headers: Record<string, string>,
  body: string,
) => Promise<{ status: number; body: unknown }>;

async function receiver(...middleware: Middleware[]): Promise<Deliver> {
  let received = 0;
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { port: 0, host: '127.0.0.1' },
        logging: { level: 'silent' },
      }),
      provideHttp(),
      provideRoutes(
        routes('/', (r) => [
          r.post('/hook', {
            middleware,
            body: z.object({ test: z.number() }),
            handler: ({ body }) => ({
              ...body,
              received: (received += 1),
            }),
          }),
        ]),
      ),
    ],
  });
  apps.push(app);
  await app.start();
  const { port } = app.injector.get(HttpServer);
  return async (headers, body) => {
    const response = await fetch(`http://127.0.0.1:${port}/hook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    });
    return { status: response.status, body: await response.json() };
  };
}

const payload = '{"test": 2432232314}';

function hmac(secret: string, content: string): string {
  return createHmac('sha256', secret).update(content).digest('hex');
}

describe('webhooks', () => {
  it('signs as the Standard Webhooks specification does', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_614_265_330_000 });
    expect(
      signWebhook(payload, {
        secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
        id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
      }),
    ).toEqual({
      'webhook-id': 'msg_p5jXN8AQM9LWM0D4loKWxJek',
      'webhook-timestamp': '1614265330',
      'webhook-signature': 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
    });
  });

  it('lets through what it signed, and nothing else', async () => {
    const secret = createWebhookSecret();
    const deliver = await receiver(verifyWebhook({ secret }));
    const headers = signWebhook(payload, { secret });

    expect(await deliver(headers, payload)).toMatchObject({
      status: 200,
      body: { test: 2_432_232_314 },
    });
    const refused = {
      status: 401,
      body: { code: 'invalid_webhook_signature' },
    };
    expect(await deliver(headers, '{"test": 1}')).toMatchObject(refused);
    expect(await deliver({}, payload)).toMatchObject(refused);
    expect(
      await deliver({ ...headers, 'webhook-id': 'other' }, payload),
    ).toMatchObject(refused);
    expect(
      await deliver(
        signWebhook(payload, { secret: createWebhookSecret() }),
        payload,
      ),
    ).toMatchObject(refused);
  });

  it('refuses old deliveries, and those from the future', async () => {
    const secret = createWebhookSecret();
    const deliver = await receiver(verifyWebhook({ secret, tolerance: '1m' }));
    const now = Date.now();
    const signedAt = (time: number): Record<string, string> => {
      vi.useFakeTimers({ toFake: ['Date'], now: time });
      const headers = signWebhook(payload, { secret });
      vi.setSystemTime(now);
      return headers;
    };
    expect((await deliver(signedAt(now - 30_000), payload)).status).toBe(200);
    expect((await deliver(signedAt(now - 62_000), payload)).status).toBe(401);
    expect((await deliver(signedAt(now + 62_000), payload)).status).toBe(401);
  });

  it('takes both secrets while one replaces the other', async () => {
    const [old, next] = [createWebhookSecret(), createWebhookSecret()];
    const both = await receiver(verifyWebhook({ secret: [next, old] }));
    const one = await receiver(verifyWebhook({ secret: next }));

    expect(
      (await both(signWebhook(payload, { secret: old }), payload)).status,
    ).toBe(200);
    expect(
      (await one(signWebhook(payload, { secret: [old, next] }), payload))
        .status,
    ).toBe(200);
  });

  it('checks the signatures of GitHub, Slack and Stripe', async () => {
    const secret = "It's a Secret to Everybody";
    expect(hmac(secret, 'Hello, World!')).toBe(
      '757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
    );
    const now = String(Math.floor(Date.now() / 1000));
    const senders = {
      github: { 'x-hub-signature-256': `sha256=${hmac(secret, payload)}` },
      slack: {
        'x-slack-request-timestamp': now,
        'x-slack-signature': `v0=${hmac(secret, `v0:${now}:${payload}`)}`,
      },
      stripe: {
        'stripe-signature': `t=${now},v1=${'0'.repeat(64)},v1=${hmac(secret, `${now}.${payload}`)},v0=ignored`,
      },
    };
    for (const scheme of ['github', 'slack', 'stripe'] as const) {
      const deliver = await receiver(verifyWebhook({ scheme, secret }));
      expect((await deliver(senders[scheme], payload)).status).toBe(200);
      expect((await deliver(senders[scheme], '{"test":1}')).status).toBe(401);
      expect((await deliver({}, payload)).status).toBe(401);
    }
  });

  it('handles each event once with idempotent()', async () => {
    const secret = createWebhookSecret();
    const deliver = await receiver(
      verifyWebhook({ secret }),
      idempotent({ header: 'webhook-id', required: true }),
    );
    const attempt = async (): ReturnType<Deliver> =>
      deliver(signWebhook(payload, { secret, id: 'evt_1' }), payload);
    expect(await attempt()).toMatchObject({ body: { received: 1 } });
    expect(await attempt()).toMatchObject({ body: { received: 1 } });
  });

  it('refuses secrets it cannot use', () => {
    expect(() => verifyWebhook({ secret: 'plain' })).toThrow('whsec_');
    expect(() => verifyWebhook({ secret: [] })).toThrow('needs a secret');
    expect(() => verifyWebhook({ scheme: 'github', secret: '' })).toThrow(
      'needs a secret',
    );
    expect(() =>
      signWebhook('', { secret: createWebhookSecret(), id: 'a.b' }),
    ).toThrow('without a full stop');
  });
});
