import {
  type Application,
  createApplication,
  HealthServer,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
} from '@tessellation/core';
import { HttpServer } from '@tessellation/http';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { appProviders } from './app.ts';

const ADA = 'ada-test-key';
const GRACE = 'grace-test-key';

let app: Application;
let api: string;
let health: string;
let logs: LogRecord[];

async function request(
  method: string,
  path: string,
  options: {
    body?: unknown;
    key?: string;
    headers?: Record<string, string>;
  } = {},
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read arbitrary JSON
): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      ...(options.body === undefined
        ? {}
        : { 'content-type': 'application/json' }),
      ...(options.key === undefined ? {} : { 'x-api-key': options.key }),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text === '' ? undefined : JSON.parse(text),
    headers: response.headers,
  };
}

beforeEach(async () => {
  logs = [];
  app = createApplication({
    providers: [
      ...appProviders(),
      // The whole configuration, instead of reading config/*.yaml.
      provideConfigValues({
        http: {
          port: 0,
          host: '127.0.0.1',
          cors: { origins: ['https://app.example.com'] },
          docs: { title: 'Example Projects API' },
        },
        health: { port: 0, host: '127.0.0.1' },
        auth: { apiKeys: { ada: ADA, grace: GRACE } },
        projects: { maxTasksPerProject: 2 },
        logging: { levels: { projects: 'debug' } },
      }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
    ],
  });
  await app.start();
  api = `http://127.0.0.1:${app.injector.get(HttpServer).port}/api`;
  health = `http://127.0.0.1:${app.injector.get(HealthServer).address?.port}`;
});

afterEach(async () => {
  await app.stop();
});

async function createProject(name = 'Launch'): Promise<string> {
  const { body } = await request('POST', '/projects', {
    body: { name },
    key: ADA,
  });
  return body.id as string;
}

describe('example app', () => {
  it('is ready once the store has connected', async () => {
    const response = await fetch(`${health}/readyz`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      checks: { store: { status: 'up' } },
    });
    expect(logs.map((record) => record.message)).toContain('Store connected');
  });

  it('creates and lists projects, without leaking internal fields', async () => {
    const created = await request('POST', '/projects', {
      body: { name: ' Launch ' },
      key: ADA,
    });

    expect(created.status).toBe(201);
    expect(created.headers.get('location')).toBe(
      `/api/projects/${created.body.id}`,
    );
    expect(created.body).toEqual({
      id: expect.any(String),
      name: 'Launch',
      owner: 'ada',
      createdAt: expect.any(String),
      taskCount: 0,
    });
    expect((await request('GET', '/projects')).body).toEqual([created.body]);
    expect(
      (await request('GET', `/projects/${created.body.id}`)).body,
    ).not.toHaveProperty('auditTrail');
  });

  it('requires an API key to make changes', async () => {
    const missing = await request('POST', '/projects', { body: { name: 'x' } });
    const wrong = await request('POST', '/projects', {
      body: { name: 'x' },
      key: 'nope',
    });

    expect(missing.status).toBe(401);
    expect(missing.body.detail).toBe(
      'Send a valid API key in the x-api-key header.',
    );
    expect(wrong.status).toBe(401);
    expect((await request('GET', '/me', { key: GRACE })).body).toEqual({
      name: 'grace',
    });
  });

  it('manages tasks under a project', async () => {
    const projectId = await createProject();

    const task = await request('POST', `/projects/${projectId}/tasks`, {
      body: { title: 'Write docs' },
      key: GRACE,
    });
    expect(task.status).toBe(201);
    expect(task.body).toMatchObject({
      title: 'Write docs',
      done: false,
      createdBy: 'grace',
    });

    const updated = await request(
      'PATCH',
      `/projects/${projectId}/tasks/${task.body.id}`,
      {
        body: { done: true },
        key: ADA,
      },
    );
    expect(updated.body.done).toBe(true);

    expect(
      (await request('GET', `/projects/${projectId}/tasks?done=true`)).body,
    ).toHaveLength(1);
    expect(
      (await request('GET', `/projects/${projectId}/tasks?done=false`)).body,
    ).toHaveLength(0);
    expect(
      (await request('GET', `/projects/${projectId}`)).body.taskCount,
    ).toBe(1);
  });

  it('enforces the task limit from config', async () => {
    const projectId = await createProject();
    const add = () =>
      request('POST', `/projects/${projectId}/tasks`, {
        body: { title: 't' },
        key: ADA,
      });

    await add();
    await add();
    const third = await add();

    expect(third.status).toBe(409);
    expect(third.body.detail).toBe('A project can have at most 2 tasks.');
  });

  it('validates input and reports missing resources', async () => {
    const badId = await request('GET', '/projects/not-a-uuid');
    expect(badId.status).toBe(400);
    expect(badId.body.issues).toEqual([
      { in: 'params', path: 'projectId', message: 'Invalid UUID' },
    ]);

    const missing = await request('GET', `/projects/${crypto.randomUUID()}`);
    expect(missing.status).toBe(404);

    const emptyName = await request('POST', '/projects', {
      body: { name: '  ' },
      key: ADA,
    });
    expect(emptyName.status).toBe(400);
    expect(emptyName.body.issues[0]).toMatchObject({
      in: 'body',
      path: 'name',
    });
  });

  it('deletes projects', async () => {
    const projectId = await createProject();

    expect(
      (await request('DELETE', `/projects/${projectId}`, { key: ADA })).status,
    ).toBe(204);
    expect((await request('GET', `/projects/${projectId}`)).status).toBe(404);
  });

  it('limits how fast projects are created', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      statuses.push(
        (
          await request('POST', '/projects', {
            body: { name: `p${i}` },
            key: ADA,
          })
        ).status,
      );
    }

    expect(statuses.slice(0, 10).every((status) => status === 201)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('tags logs with the request id', async () => {
    const response = await request('POST', '/projects', {
      body: { name: 'Logged' },
      key: ADA,
    });
    const created = logs.find((record) => record.message === 'Project created');

    expect(created?.fields['requestId']).toBe(
      response.headers.get('x-request-id'),
    );
  });

  it('adds Server-Timing and CORS headers', async () => {
    const response = await request('GET', '/projects', {
      headers: { origin: 'https://app.example.com' },
    });

    expect(response.headers.get('server-timing')).toMatch(
      /^app;dur=\d+\.\d\d$/,
    );
    expect(response.headers.get('access-control-allow-origin')).toBe(
      'https://app.example.com',
    );
  });

  it('documents the API', async () => {
    const spec = (await (
      await fetch(api.replace('/api', '/docs/openapi.json'))
    ).json()) as {
      info: { title: string };
      paths: Record<string, unknown>;
      components: { schemas: Record<string, unknown> };
    };

    expect(spec.info.title).toBe('Example Projects API');
    expect(Object.keys(spec.paths)).toEqual([
      '/api/projects',
      '/api/projects/{projectId}',
      '/api/projects/{projectId}/tasks',
      '/api/projects/{projectId}/tasks/{taskId}',
      '/api/me',
    ]);
    expect(Object.keys(spec.components.schemas).sort()).toEqual([
      'ProblemDetails',
      'Project',
      'Task',
    ]);
  });
});
