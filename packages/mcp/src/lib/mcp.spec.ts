import {
  type CallToolResult,
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { inject, type Provider } from '@tessellation/core';
import { createTestApplication } from '@tessellation/core/testing';
import {
  apiKeyAuth,
  authenticated,
  created,
  HttpServer,
  noContent,
  notFound,
  principal,
  provideApiVersions,
  provideAuth,
  provideHttp,
  provideRoutes,
  reply,
  routes,
  type RouteTree,
  upload,
} from '@tessellation/http';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';

import { type McpOptions, provideMcp } from '../index.js';

const Note = z
  .object({ id: z.number().int(), text: z.string() })
  .meta({ id: 'Note' });

class Notes {
  readonly all = [
    { id: 1, text: 'one', secret: 's' },
    { id: 2, text: 'two', secret: 's' },
  ];
}

const noteRoutes = routes('/notes', { tool: true }, (r) => [
  r.get('/', {
    name: 'list_notes',
    summary: 'List notes',
    description: 'The oldest first.',
    query: z.object({
      limit: z.coerce.number().int().default(10),
      tag: z.array(z.string()).optional(),
    }),
    response: z.array(Note),
    handler: ({ query }) => inject(Notes).all.slice(0, query.limit),
  }),
  r.post('/', {
    summary: 'Add a note',
    body: z.object({ text: z.string().min(1), like: Note.optional() }),
    response: { 201: Note },
    handler: ({ body }) => created({ id: 3, text: body.text, secret: 's' }),
  }),
  r.get('/:id', {
    name: 'get_note',
    params: z.object({ id: z.coerce.number().int() }),
    response: Note,
    handler: ({ params }) => {
      const note = inject(Notes).all.find(({ id }) => id === params.id);
      if (note === undefined) {
        throw notFound(`No note ${params.id}.`);
      }
      return note;
    },
  }),
  r.delete('/:id', {
    tool: { name: 'delete_note', title: 'Delete', description: 'For good.' },
    handler: () => noContent(),
  }),
  r.get('/internal', { tool: false, handler: () => 'internal' }),
]);

async function start(
  extra: Provider[],
  options?: McpOptions,
  http: Record<string, unknown> = {},
): Promise<{
  app: Awaited<ReturnType<typeof createTestApplication>>;
  url: URL;
  [Symbol.asyncDispose]: () => Promise<void>;
}> {
  const app = await createTestApplication({
    providers: [
      Notes,
      ...extra,
      provideMcp(options),
      provideHttp({ prefix: '/api' }),
    ],
    config: {
      http: { transport: 'node', port: 0, host: '127.0.0.1', ...http },
      application: { name: 'notes' },
    },
  });
  const { port } = app.injector.get(HttpServer);
  return {
    app,
    url: new URL(`http://127.0.0.1:${port}/api/mcp`),
    [Symbol.asyncDispose]: () => app.stop(),
  };
}

async function connect(
  url: URL,
  headers: Record<string, string> = {},
  versions?: 'legacy',
): Promise<Client> {
  const client = new Client(
    { name: 'test', version: '1.0.0' },
    versions === 'legacy' ? {} : { versionNegotiation: { mode: 'auto' } },
  );
  onTestFinished(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(url, { requestInit: { headers } }),
  );
  return client;
}

describe('provideMcp()', () => {
  it('lists the routes that are tools, with their schemas', async () => {
    await using server = await start([provideRoutes(noteRoutes)], {
      version: '1.2.3',
      instructions: 'Notes.',
    });
    const client = await connect(server.url);

    const { tools } = await client.listTools();

    expect(client.getServerVersion()).toMatchObject({
      name: 'notes',
      version: '1.2.3',
    });
    expect(client.getInstructions()).toBe('Notes.');
    expect(tools.map(({ name }) => name)).toEqual([
      'list_notes',
      'post_api_notes',
      'get_note',
      'delete_note',
    ]);
    const [list, add, get, remove] = tools;
    expect(list).toMatchObject({
      title: 'List notes',
      description: 'List notes\n\nThe oldest first.',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'integer' }, tag: { type: 'array' } },
        required: [],
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    });
    expect(list).not.toHaveProperty('outputSchema');
    expect(add).toMatchObject({
      inputSchema: {
        properties: {
          body: { properties: { like: { $ref: '#/$defs/Note' } } },
        },
        required: ['body'],
        $defs: { Note: { type: 'object' } },
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    });
    expect(get).toMatchObject({
      inputSchema: {
        properties: { id: { type: 'integer' } },
        required: ['id'],
      },
      outputSchema: { type: 'object', properties: { text: {} } },
    });
    expect(remove).toMatchObject({
      title: 'Delete',
      description: 'For good.',
      annotations: { destructiveHint: true },
    });
  });

  it.each([
    ['auto', '2026-07-28'],
    ['legacy', '2025-11-25'],
  ] as const)('calls routes, for %s clients of %s', async (mode, version) => {
    await using server = await start([provideRoutes(noteRoutes)]);
    const client = await connect(
      server.url,
      {},
      mode === 'legacy' ? mode : undefined,
    );
    const call = (
      name: string,
      args: Record<string, unknown> = {},
    ): Promise<CallToolResult> => client.callTool({ name, arguments: args });

    expect(client.getNegotiatedProtocolVersion()).toBe(version);
    expect(await call('list_notes', { limit: 1 })).toMatchObject({
      content: [{ type: 'text', text: '[{"id":1,"text":"one"}]' }],
    });
    expect(await call('get_note', { id: 2 })).toMatchObject({
      structuredContent: { id: 2, text: 'two' },
    });
    expect(
      await call('post_api_notes', { body: { text: 'three' } }),
    ).toMatchObject({ structuredContent: { id: 3, text: 'three' } });
    expect(await call('delete_note', { id: 'a/../b' })).toMatchObject({
      content: [{ text: 'Done, with status 204.' }],
    });
  });

  it('has the tools of the API version the client asks for', async () => {
    const versioned = routes('/items', { tool: true }, (r) => [
      r.get('/', {
        tool: { name: 'list_items', description: 'All of them.' },
        versions: { before: '2' },
        handler: () => 'first',
      }),
      r.get('/', {
        tool: { name: 'list_items', description: 'A page of them.' },
        versions: { from: '2' },
        handler: () => 'second',
      }),
      r.get('/count', {
        name: 'count_items',
        versions: { from: '2' },
        handler: () => 2,
      }),
    ]);
    await using running = await start([
      provideApiVersions({ versions: ['1', '2'] }),
      provideRoutes(versioned),
    ]);
    const older = await connect(running.url);
    const newer = await connect(running.url, { 'api-version': '2' });

    expect((await older.listTools()).tools).toMatchObject([
      { name: 'list_items', description: 'All of them.' },
    ]);
    expect((await newer.listTools()).tools).toMatchObject([
      { name: 'list_items', description: 'A page of them.' },
      { name: 'count_items' },
    ]);
    expect(await older.callTool({ name: 'list_items' })).toMatchObject({
      content: [{ text: 'first' }],
    });
    expect(await newer.callTool({ name: 'list_items' })).toMatchObject({
      content: [{ text: 'second' }],
    });
  });

  it('answers mistakes as errors the model can read', async () => {
    await using server = await start([provideRoutes(noteRoutes)]);
    const client = await connect(server.url);
    const failed = async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<string> => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      return JSON.stringify(result.content);
    };

    expect(await failed('get_note', { id: 9 })).toContain('No note 9.');
    expect(await failed('get_note', { id: 'x' })).toContain('params');
    expect(await failed('get_note', {})).toContain('needs the');
    expect(await failed('get_note', { id: { a: 1 } })).toContain(
      'must be a string, a number or a boolean',
    );
    expect(await failed('get_note', { id: 1, no: 1 })).toContain(
      'There is no argument',
    );
    expect(await failed('post_api_notes', {})).toContain('body');
  });

  it('calls a route as the client that called the tool', async () => {
    const seen: unknown[] = [];
    const secured = routes('/me', { middleware: [authenticated()] }, (r) => [
      r.get('/', {
        name: 'me',
        tool: true,
        handler: ({ request }) => {
          const { headers, remoteAddress, id } = request;
          seen.push([headers['accept'], headers['x-tenant'], remoteAddress]);
          expect(id).toBeDefined();
          return { id: principal().id };
        },
      }),
    ]);
    await using server = await start([
      provideAuth(apiKeyAuth({ keys: { ada: 'key' } })),
      provideRoutes(secured),
    ]);
    const anonymous = await connect(server.url);
    const ada = await connect(server.url, {
      'x-api-key': 'key',
      'x-tenant': 'acme',
    });

    expect(await anonymous.callTool({ name: 'me' })).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('"status":401') as string }],
    });
    expect(await ada.callTool({ name: 'me' })).toMatchObject({
      content: [{ text: '{"id":"ada"}' }],
    });
    expect(seen).toEqual([[undefined, 'acme', '127.0.0.1']]);
  });

  it('guards the endpoint with middleware, and refuses unknown origins', async () => {
    await using server = await start(
      [provideAuth(apiKeyAuth({ keys: { ada: 'key' } }))],
      { middleware: [authenticated()] },
      { cors: { origins: ['https://app.example'] } },
    );
    const post = (headers: Record<string, string>): Promise<Response> =>
      fetch(server.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });

    expect((await post({})).status).toBe(401);
    const key = { 'x-api-key': 'key' };
    expect((await post(key)).status).toBe(200);
    expect((await post({ ...key, origin: 'https://app.example' })).status).toBe(
      200,
    );
    const { origin } = server.url;
    expect((await post({ ...key, origin })).status).toBe(403);
    expect((await fetch(server.url, { headers: key })).status).toBe(405);
  });

  it('adds resources and tools with the SDK, in the injection context', async () => {
    await using server = await start([], {
      configure: (mcp) => {
        const notes = inject(Notes);
        mcp.registerTool('count', { description: 'Count' }, () => ({
          content: [{ type: 'text', text: String(notes.all.length) }],
        }));
      },
    });
    const client = await connect(server.url);

    expect(await client.callTool({ name: 'count' })).toMatchObject({
      content: [{ text: '2' }],
    });
  });

  it('returns images, and refuses what a tool cannot return', async () => {
    const files = routes('/files', { tool: true }, (r) => [
      r.get('/image', {
        name: 'image',
        handler: () =>
          reply(200, new Uint8Array([1, 2]), { 'content-type': 'image/png' }),
      }),
      r.get('/zip', {
        name: 'zip',
        handler: () =>
          reply(200, new Uint8Array([1]), {
            'content-type': 'application/zip',
          }),
      }),
    ]);
    await using server = await start([provideRoutes(files)]);
    const client = await connect(server.url);

    expect(await client.callTool({ name: 'image' })).toMatchObject({
      content: [{ type: 'image', mimeType: 'image/png', data: 'AQI=' }],
    });
    expect(await client.callTool({ name: 'zip' })).toMatchObject({
      isError: true,
    });
  });

  it('aborts the route when the client gives up', async () => {
    const aborted = vi.fn();
    const slow = routes('/slow', (r) => [
      r.get('/', {
        name: 'slow',
        tool: true,
        handler: async ({ signal }) => {
          await new Promise<void>((resolve) => {
            signal.addEventListener('abort', () => {
              aborted();
              resolve();
            });
          });
          return 'late';
        },
      }),
    ]);
    await using server = await start([provideRoutes(slow)]);
    const client = await connect(server.url);

    await expect(
      client.callTool({ name: 'slow' }, { timeout: 100 }),
    ).rejects.toThrow();
    await vi.waitFor(() => {
      expect(aborted).toHaveBeenCalledOnce();
    });
  });

  it('does not start with tools that cannot work', async () => {
    const starting = (tree: RouteTree): Promise<unknown> =>
      start([provideRoutes(tree)]);
    const handler = (): string => '';

    await expect(
      starting(
        routes('/a', { tool: true }, (r) => [
          r.post('/', { body: upload(), handler }),
        ]),
      ),
    ).rejects.toThrow('POST /api/a cannot be a tool');
    await expect(
      starting(
        routes('/a', { tool: true }, (r) => [
          r.get('/x', { name: 'same', handler }),
          r.get('/y', { tool: { name: 'same' }, handler }),
        ]),
      ),
    ).rejects.toThrow('Two tools are named "same": GET /api/a/x and');
    await expect(
      starting(
        routes('/a', { tool: true }, (r) => [
          r.get('/:id', { query: z.object({ id: z.string() }), handler }),
        ]),
      ),
    ).rejects.toThrow('are named "id"');
  });
});

describe('two applications', () => {
  it('can share a list of providers', async () => {
    const providers = [
      Notes,
      provideRoutes(noteRoutes),
      provideMcp(),
      provideHttp(),
    ];
    await using first = await createTestApplication({ providers });
    await using second = await createTestApplication({ providers });

    expect(first.injector.get(HttpServer)).not.toBe(
      second.injector.get(HttpServer),
    );
  });
});
