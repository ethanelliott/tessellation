import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  bootstrapApplication,
  createApplication,
  inject,
  onStart,
  provideCommand,
  provideConfigValues,
  runCommand,
} from '@tessellation/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  apiKeyAuth,
  authenticated,
  HttpServer,
  provideAuth,
  provideHttp,
  provideRoutes,
  routes,
  urlFor,
} from '../index.js';

afterEach(() => vi.restoreAllMocks());

const providers = [
  provideAuth(apiKeyAuth({ keys: {} })),
  provideRoutes(
    routes('/users', (r) => [
      r.get('/:id', {
        name: 'user',
        middleware: [authenticated()],
        response: z.object({ id: z.string() }),
        handler: ({ params }) => params,
      }),
    ]),
  ),
  provideHttp({ prefix: '/api' }),
  provideConfigValues({
    http: { port: 1, docs: { title: 'Users' } },
    logging: { level: 'silent' },
  }),
];

describe('the openapi command', () => {
  it('writes the document without starting the application', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'tessellation-openapi-'));
    const start = vi.fn(() => undefined);
    const app = createApplication({
      providers: [...providers, onStart(start)],
    });
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);

    const file = join(directory, 'dist/openapi.json');
    expect(await runCommand(app, ['openapi', file])).toBe(0);
    const text = await readFile(file, 'utf8');
    await rm(directory, { recursive: true });
    expect(JSON.parse(text)).toMatchObject({
      info: { title: 'Users' },
      paths: { '/api/users/{id}': { get: { security: [{ apiKey: [] }] } } },
    });

    await runCommand(app, ['openapi']);
    expect(out).toHaveBeenCalledWith(text);
    expect(start).not.toHaveBeenCalled();
  });
});

describe('HTTP while a command runs', () => {
  it('builds URLs but does not listen', async () => {
    const seen: unknown[] = [];
    await bootstrapApplication({
      args: ['run', 'look'],
      providers: [
        ...providers,
        provideCommand({
          name: 'look',
          run: () => {
            seen.push(inject(HttpServer).port, urlFor('user', { id: '7' }));
          },
        }),
      ],
    });
    expect(seen).toEqual([undefined, '/api/users/7']);
  });
});
