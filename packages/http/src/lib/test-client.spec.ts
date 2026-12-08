import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  apiKeyAuth,
  created,
  HttpServer,
  noContent,
  principal,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
} from '../index.js';
import { testClient } from '../testing.js';

const tree = routes('/notes', (r) => [
  r.get('/', {
    handler: ({ request }) => ({
      page: request.queryString,
      user: principal().id,
    }),
  }),
  r.post('/', {
    body: z.object({ text: z.string() }),
    handler: ({ body }) =>
      created({ text: body.text }, '/notes/1').cookie('last', body.text),
  }),
  r.delete('/:id', { handler: () => noContent() }),
]);

async function start(
  config?: Record<string, unknown>,
): Promise<TestApplication> {
  return createTestApplication({
    providers: [
      provideRoutes(tree),
      provideHttp({ port: 3000 }),
      provideAuth(apiKeyAuth({ keys: { ada: 'ada-key', grace: 'grace-key' } })),
    ],
    config,
  });
}

describe('testClient', () => {
  it('answers with standard responses, sending default headers', async () => {
    await using app = await start();
    const client = testClient(app, { headers: { 'x-api-key': 'ada-key' } });

    const response = await client.post('/notes', { text: 'hi' });

    expect(response.status).toBe(201);
    expect(response.headers.get('location')).toBe('/notes/1');
    expect(response.headers.getSetCookie()).toEqual([
      expect.stringMatching(/^last=hi;/),
    ]);
    expect(await response.json()).toEqual({ text: 'hi' });
  });

  it('switches headers per client and per request', async () => {
    await using app = await start();
    const anonymous = testClient(app);
    const grace = anonymous.withHeaders({ 'x-api-key': 'grace-key' });

    expect((await anonymous.get('/notes')).status).toBe(401);
    expect(await (await grace.get('/notes?page=2')).json()).toEqual({
      page: 'page=2',
      user: 'grace',
    });
    const asAda = await grace.get('/notes', {
      headers: { 'x-api-key': 'ada-key' },
    });
    expect(await asAda.json()).toMatchObject({ user: 'ada' });
  });

  it('sends problem details and empty bodies as they are', async () => {
    await using app = await start();
    const client = testClient(app, { headers: { 'x-api-key': 'ada-key' } });

    const invalid = await client.post('/notes', { text: 1 });
    const deleted = await client.delete('/notes/1');

    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('content-type')).toBe(
      'application/problem+json',
    );
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe('');
  });

  it('serves in memory by default in a test application', async () => {
    await using app = await start();

    expect(app.get(HttpServer).transport).toBe('none');
    expect(app.get(HttpServer).port).toBeUndefined();
  });

  it('serves over a socket when config sets a transport', async () => {
    await using app = await start({
      http: { transport: 'node', port: 0, host: '127.0.0.1' },
    });

    expect(app.get(HttpServer).transport).toBe('node');
    expect(app.get(HttpServer).port).toBeGreaterThan(0);
  });
});
