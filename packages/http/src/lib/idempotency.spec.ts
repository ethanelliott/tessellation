import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { currentTenant } from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  apiKeyAuth,
  created,
  IDEMPOTENCY_STORE,
  type IdempotencyOptions,
  idempotent,
  MemoryIdempotencyStore,
  type Middleware,
  noContent,
  provideAuth,
  provideHttp,
  provideRoutes,
  reply,
  routes,
  stream,
  tenancy,
  upload,
} from '../index.js';
import { testClient } from '../testing.js';

let app: TestApplication | undefined;

afterEach(async () => {
  await app?.stop();
  app = undefined;
});

interface Counters {
  payments: number;
}

async function start(
  options: IdempotencyOptions = {},
): Promise<{ client: ReturnType<typeof testClient>; counters: Counters }> {
  const counters: Counters = { payments: 0 };
  const gate = { open: Promise.resolve() };
  const tree = routes(
    '/payments',
    { middleware: [idempotent(options)] },
    (r) => [
      r.post('/', {
        response: {
          201: z.object({ id: z.number(), amount: z.number() }),
        },
        handler: async ({ request }) => {
          counters.payments += 1;
          await sleep(Number(request.header('x-slow') ?? 0));
          await gate.open;
          return created(
            { id: counters.payments, amount: 10, secret: 'stripped' },
            `/payments/${counters.payments}`,
          ).cookie('last', String(counters.payments));
        },
      }),
      r.post('/fail', {
        handler: () => {
          counters.payments += 1;
          throw new Error('boom');
        },
      }),
      r.post('/stream', {
        handler: () => {
          counters.payments += 1;
          return stream(letters());
        },
      }),
      r.post('/upload', {
        body: upload(),
        handler: ({ body }) => body.text(),
      }),
      r.delete('/:id', { handler: () => noContent() }),
      r.get('/', { handler: () => ({ count: counters.payments }) }),
    ],
  );
  app = await createTestApplication({
    providers: [
      provideRoutes(tree),
      provideHttp({ port: 3000 }),
      provideAuth(apiKeyAuth({ keys: { ada: 'ada-key', grace: 'grace-key' } })),
    ],
    config: { logging: { level: 'silent' } },
  });
  return { client: testClient(app), counters };
}

const asAda = { 'x-api-key': 'ada-key' };

async function* letters(): AsyncGenerator<string> {
  yield await Promise.resolve('a');
  yield 'b';
}

describe('idempotent()', () => {
  it('runs a keyed request once and replays its response exactly', async () => {
    const { client, counters } = await start();
    const send = (): Promise<Response> =>
      client.fetch('/payments', {
        method: 'POST',
        headers: { 'idempotency-key': 'pay-1' },
      });

    const first = await send();
    const again = await send();

    expect(counters.payments).toBe(1);
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(await again.text()).toBe(await first.text());
    expect(again.headers.get('location')).toBe('/payments/1');
    expect(again.headers.get('content-type')).toBe('application/json');
    expect(again.headers.get('set-cookie')).toContain('last=1');
    expect(again.headers.get('idempotency-replayed')).toBe('true');
    expect(first.headers.get('idempotency-replayed')).toBeNull();
  });

  it('keeps the response as the route serialized it', async () => {
    const { client } = await start();
    const send = (): Promise<Response> =>
      client.fetch('/payments', {
        method: 'POST',
        headers: { 'idempotency-key': 'pay-2' },
      });

    await send();
    expect(await (await send()).json()).toEqual({ id: 1, amount: 10 });
  });

  it('runs requests without a key, or with different keys, as usual', async () => {
    const { client, counters } = await start();
    await client.fetch('/payments', { method: 'POST' });
    await client.fetch('/payments', { method: 'POST' });
    await client.fetch('/payments', {
      method: 'POST',
      headers: { 'idempotency-key': 'a' },
    });
    await client.fetch('/payments', {
      method: 'POST',
      headers: { 'idempotency-key': 'b' },
    });

    expect(counters.payments).toBe(4);
  });

  it('scopes keys to the principal', async () => {
    const { client, counters } = await start();
    for (const key of ['ada-key', 'grace-key', 'ada-key']) {
      await client.fetch('/payments', {
        method: 'POST',
        headers: { 'idempotency-key': 'shared', 'x-api-key': key },
      });
    }

    expect(counters.payments).toBe(2);
  });

  it('answers 409 to a retry while the first request runs', async () => {
    const { client, counters } = await start();
    const headers = { 'idempotency-key': 'slow', 'x-slow': '50', ...asAda };
    const [first, second] = await Promise.all([
      client.fetch('/payments', { method: 'POST', headers }),
      new Promise((resolve) => setTimeout(resolve, 10)).then(() =>
        client.fetch('/payments', { method: 'POST', headers }),
      ),
    ]);

    expect(first.status).toBe(201);
    expect(second.status).toBe(409);
    expect(second.headers.get('retry-after')).toBe('1');
    expect(await second.json()).toMatchObject({
      code: 'idempotency_key_in_use',
    });
    expect(counters.payments).toBe(1);
  });

  it('holds the key for as long as the request runs', async () => {
    const { client, counters } = await start({ lockTimeout: 60 });
    const store = app?.injector.get(IDEMPOTENCY_STORE);
    const slow = { headers: { 'idempotency-key': 'k', 'x-slow': '300' } };
    const first = client.post('/payments', undefined, slow);
    await sleep(200);
    const retry = await client.post('/payments', undefined, slow);
    expect(retry.status).toBe(409);
    expect((await first).status).toBe(201);
    expect(counters.payments).toBe(1);

    const complete = vi.spyOn(
      store ?? new MemoryIdempotencyStore(),
      'complete',
    );
    await sleep(100);
    const replayed = await client.post('/payments', undefined, slow);
    expect(replayed.headers.get('idempotency-replayed')).toBe('true');
    expect(complete).not.toHaveBeenCalled();
  });

  it('answers a request whose key it could not go on holding', async () => {
    const { client } = await start({ lockTimeout: 60 });
    const store = app?.injector.get(IDEMPOTENCY_STORE);
    vi.spyOn(
      store ?? new MemoryIdempotencyStore(),
      'complete',
    ).mockRejectedValueOnce(new Error('The store is down.'));
    const response = await client.post('/payments', undefined, {
      headers: { 'idempotency-key': 'k', 'x-slow': '100' },
    });
    expect(response.status).toBe(201);
  });

  it('answers 422 when a key is reused for another request', async () => {
    const { client } = await start();
    await client.fetch('/payments?currency=usd', {
      method: 'POST',
      headers: { 'idempotency-key': 'k' },
    });
    const reused = await client.fetch('/payments?currency=eur', {
      method: 'POST',
      headers: { 'idempotency-key': 'k' },
    });

    expect(reused.status).toBe(422);
    expect(await reused.json()).toMatchObject({
      code: 'idempotency_key_reused',
    });
  });

  it('answers 422 when a key is reused with another body', async () => {
    const { client, counters } = await start();
    const send = (body: string): Promise<Response> =>
      client.fetch('/payments', {
        method: 'POST',
        headers: { 'idempotency-key': 'k' },
        body,
      });

    expect((await send('{"amount":10}')).status).toBe(201);
    expect((await send('{"amount":10}')).status).toBe(201);
    const reused = await send('{"amount":99}');

    expect(reused.status).toBe(422);
    expect(await reused.json()).toMatchObject({
      code: 'idempotency_key_reused',
    });
    expect(counters.payments).toBe(1);
  });

  it('takes a form sent again under another boundary as the same request', async () => {
    const { client, counters } = await start();
    const send = async (amount: string): Promise<number> => {
      const form = new FormData();
      form.set('amount', amount);
      const encoded = new Request('http://localhost', {
        method: 'POST',
        body: form,
      });
      const response = await client.fetch('/payments', {
        method: 'POST',
        headers: {
          'idempotency-key': 'form',
          'content-type': encoded.headers.get('content-type') ?? '',
        },
        body: await encoded.bytes(),
      });
      return response.status;
    };

    expect([await send('10'), await send('10'), await send('99')]).toEqual([
      201, 201, 422,
    ]);
    expect(counters.payments).toBe(1);
  });

  it('can leave bodies out, and never reads a streamed one', async () => {
    const { client, counters } = await start({ compareBody: false });
    for (const body of ['1', '2']) {
      const response = await client.fetch('/payments', {
        method: 'POST',
        headers: { 'idempotency-key': 'k' },
        body,
      });
      expect(response.status).toBe(201);
    }
    expect(counters.payments).toBe(1);

    await app?.stop();
    const strict = await start();
    for (const body of ['one', 'two']) {
      const response = await strict.client.fetch('/payments/upload', {
        method: 'POST',
        headers: { 'idempotency-key': 'k' },
        body,
      });
      expect(await response.text()).toBe('one');
    }
  });

  it('replays responses kept before bodies were compared', async () => {
    const { client, counters } = await start();
    const store = app?.injector.get(IDEMPOTENCY_STORE);
    const target = createHash('sha256')
      .update('POST /payments?')
      .digest('base64url');
    await store?.complete(
      'POST /payments||old',
      {
        state: 'done',
        fingerprint: target,
        response: { status: 204, headers: {}, cookies: [] },
      },
      60_000,
    );

    const response = await client.fetch('/payments', {
      method: 'POST',
      headers: { 'idempotency-key': 'old' },
      body: '{}',
    });

    expect(response.status).toBe(204);
    expect(counters.payments).toBe(0);
  });

  it('does not keep server errors or streamed responses, so they run again', async () => {
    const { client, counters } = await start();
    for (const path of ['/payments/fail', '/payments/fail']) {
      const response = await client.fetch(path, {
        method: 'POST',
        headers: { 'idempotency-key': 'fails' },
      });
      expect(response.status).toBe(500);
    }
    for (const path of ['/payments/stream', '/payments/stream']) {
      const response = await client.fetch(path, {
        method: 'POST',
        headers: { 'idempotency-key': 'streams' },
      });
      expect(await response.text()).toBe('ab');
    }

    expect(counters.payments).toBe(4);
  });

  it.each([408, 425, 429, 499])(
    'does not keep a %i, so the retry runs',
    async (status) => {
      let calls = 0;
      app = await createTestApplication({
        providers: [
          provideRoutes(
            routes('/', { middleware: [idempotent()] }, (r) => [
              r.post('/busy', {
                handler: () => {
                  calls += 1;
                  return calls === 1
                    ? reply(status, { error: 'later' })
                    : reply(200, { done: true });
                },
              }),
            ]),
          ),
          provideHttp(),
        ],
      });
      const client = testClient(app);
      const send = (): Promise<Response> =>
        client.fetch('/busy', {
          method: 'POST',
          headers: { 'idempotency-key': 'k' },
        });

      expect((await send()).status).toBe(status);
      expect((await send()).status).toBe(200);
      expect((await send()).headers.get('idempotency-replayed')).toBe('true');
      expect(calls).toBe(2);
    },
  );

  it('replays responses without a body', async () => {
    const { client } = await start();
    const send = (): Promise<Response> =>
      client.fetch('/payments/1', {
        method: 'DELETE',
        headers: { 'idempotency-key': 'gone' },
      });

    await send();
    const again = await send();
    expect(again.status).toBe(204);
    expect(again.headers.get('content-type')).toBeNull();
    expect(again.headers.get('idempotency-replayed')).toBe('true');
  });

  it('can require a key, and checks its form', async () => {
    const { client } = await start({ required: true });

    const missing = await client.fetch('/payments', { method: 'POST' });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({
      code: 'idempotency_key_required',
    });

    const invalid = await client.fetch('/payments', {
      method: 'POST',
      headers: { 'idempotency-key': 'has space' },
    });
    expect(await invalid.json()).toMatchObject({
      code: 'invalid_idempotency_key',
    });

    expect((await client.fetch('/payments')).status).toBe(200);
  });

  it('keeps responses for the ttl', async () => {
    const { client, counters } = await start({ ttl: '50ms' });
    const send = (): Promise<Response> =>
      client.fetch('/payments', {
        method: 'POST',
        headers: { 'idempotency-key': 'brief' },
      });

    await send();
    await send();
    await new Promise((resolve) => setTimeout(resolve, 80));
    await send();

    expect(counters.payments).toBe(2);
    const store = app?.injector.get(IDEMPOTENCY_STORE);
    expect(store).toBeInstanceOf(MemoryIdempotencyStore);
  });
});

describe('MemoryIdempotencyStore', () => {
  it('holds at most maxKeys keys', async () => {
    const store = new MemoryIdempotencyStore({ maxKeys: 2 });
    await store.claim('a', 'f', 1000);
    await store.claim('b', 'f', 1000);
    await store.claim('c', 'f', 1000);

    expect(store.size).toBe(2);
    expect(await store.claim('a', 'f', 1000)).toBeUndefined();
  });

  it('drops the oldest responses past maxSize, and no running requests', async () => {
    const store = new MemoryIdempotencyStore({ maxSize: 1000 });
    const answer = async (key: string, length: number): Promise<void> => {
      const body = 'x'.repeat(length);
      await store.complete(
        key,
        {
          state: 'done',
          fingerprint: 'f',
          response: { status: 200, headers: {}, cookies: [], body },
        },
        1000,
      );
    };
    await store.claim('running', 'f', 1000);
    await answer('a', 400);
    await answer('b', 400);
    await answer('b', 450);
    await answer('c', 400);
    await answer('large', 2000);

    expect(store.size).toBe(3);
    expect(await store.claim('running', 'f', 1000)).toBeDefined();
    expect(await store.claim('b', 'f', 1000)).toMatchObject({ state: 'done' });
    expect(await store.claim('c', 'f', 1000)).toMatchObject({ state: 'done' });
    expect(await store.claim('a', 'f', 1000)).toBeUndefined();
    expect(await store.claim('large', 'f', 1000)).toBeUndefined();
  });
});

describe('idempotent() with tenancy()', () => {
  const tenant = tenancy(({ request }) => request.header('x-tenant'));

  async function serve(
    middleware: readonly Middleware[],
    ran: string[],
  ): Promise<ReturnType<typeof testClient>> {
    app = await createTestApplication({
      providers: [
        provideHttp(),
        provideRoutes(
          routes('/payments', { middleware }, (r) => [
            r.post('/', {
              handler: () => {
                ran.push(currentTenant());
                return currentTenant();
              },
            }),
          ]),
        ),
      ],
    });
    return testClient(app);
  }

  it('runs a request of each tenant with the same key', async () => {
    const ran: string[] = [];
    const client = await serve([tenant, idempotent()], ran);
    const pay = async (name: string): Promise<string> =>
      (
        await client.fetch('/payments', {
          method: 'POST',
          headers: { 'idempotency-key': 'order-1', 'x-tenant': name },
        })
      ).text();

    expect(await pay('acme')).toBe('acme');
    expect(await pay('globex')).toBe('globex');
    expect(await pay('acme')).toBe('acme');
    expect(ran).toEqual(['acme', 'globex']);
  });

  it('refuses to replay before the tenant is known', async () => {
    await expect(serve([idempotent(), tenant], [])).rejects.toThrow(
      'list idempotent() after tenancy()',
    );
  });
});
