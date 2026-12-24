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
  provideApiVersions,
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

  it('describes the newest API version, or the one asked for', async () => {
    const app = createApplication({
      providers: [
        provideApiVersions({ versions: ['1', '2'] }),
        provideRoutes(
          routes('/', (r) => [
            r.get('/old', { versions: { before: '2' }, handler: () => null }),
            r.get('/new', { versions: { from: '2' }, handler: () => null }),
          ]),
        ),
        ...providers,
      ],
    });
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const paths = (): string[] => {
      const document = z
        .object({ paths: z.record(z.string(), z.unknown()) })
        .parse(JSON.parse(String(out.mock.lastCall?.[0])));
      return Object.keys(document.paths);
    };

    await runCommand(app, ['openapi']);
    expect(paths()).toEqual(['/api/new', '/api/users/{id}']);
    await runCommand(app, ['openapi', '--api-version', '1']);
    expect(paths()).toEqual(['/api/old', '/api/users/{id}']);

    await expect(
      runCommand(app, ['openapi', '--api-version', '3']),
    ).rejects.toThrow('The OpenAPI document names the API version "3"');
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
