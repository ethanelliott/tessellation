import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { HealthServer, Jobs } from '@tessellation/core';
import {
  createTestApplication,
  type TestApplication,
} from '@tessellation/core/testing';
import { HttpServer } from '@tessellation/http';
import { createClient, HttpClientError } from '@tessellation/http/client';
import {
  readJson,
  type TestClient,
  testClient,
  testFetch,
} from '@tessellation/http/testing';
import { Database } from '@tessellation/postgres';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { WebSocket as Client } from 'ws';
import { z } from 'zod';

import { appProviders } from './app.ts';
import type { meRoutes, projectRoutes } from './projects/project-routes.ts';
import { projects } from './projects/schema.ts';

const ADA = 'ada-test-key';
const GRACE = 'grace-test-key';

let app: TestApplication;
let health: string;

let pglite: PGlite;
let database: PGLiteSocketServer;
let postgres: Record<string, unknown>;

beforeAll(async () => {
  pglite = await PGlite.create();
  database = new PGLiteSocketServer({ db: pglite, port: 0, host: '127.0.0.1' });
  await database.start();
  const port = Number(database.getServerConn().split(':').at(-1));
  postgres = {
    url: `postgres://postgres@127.0.0.1:${port}/postgres`,
    max: 1,
    migrations: fileURLToPath(new URL('../migrations', import.meta.url)),
  };
});

afterAll(async () => {
  await database.stop();
  await pglite.close();
});

const Project = z.object({
  id: z.string(),
  name: z.string(),
  owner: z.string(),
  createdAt: z.string(),
  taskCount: z.number(),
});

const Task = z.object({
  id: z.string(),
  title: z.string(),
  done: z.boolean(),
  createdBy: z.string(),
});

const Problem = z.object({
  detail: z.string(),
  issues: z
    .array(z.object({ in: z.string(), path: z.string(), message: z.string() }))
    .optional(),
});

const OpenApiSpec = z.object({
  info: z.object({ title: z.string() }),
  paths: z.record(
    z.string(),
    z.record(z.string(), z.object({ security: z.unknown().optional() })),
  ),
  components: z.object({
    schemas: z.object({}).loose(),
    securitySchemes: z.unknown().optional(),
  }),
});

async function bodyOf(
  response: Response | Promise<Response>,
): Promise<unknown> {
  return (await response).json();
}

let anonymous: TestClient;
let ada: TestClient;
let grace: TestClient;

async function createProject(name = 'Launch'): Promise<string> {
  return (await readJson(ada.post('/api/projects', { name }), Project)).id;
}

describe('example app', () => {
  beforeEach(async () => {
    app = await createTestApplication({
      providers: appProviders(),
      config: {
        http: {
          cors: { origins: ['https://app.example.com'] },
          docs: { enabled: true, title: 'Example Projects API' },
        },
        postgres,
        auth: { apiKeys: { ada: ADA, grace: GRACE } },
        projects: { maxTasksPerProject: 2 },
        logging: { levels: { projects: 'debug' } },
      },
    });
    health = `http://127.0.0.1:${app.get(HealthServer).address?.port}`;
    anonymous = testClient(app);
    ada = anonymous.withHeaders({ 'x-api-key': ADA });
    grace = anonymous.withHeaders({ 'x-api-key': GRACE });
  });

  afterEach(async () => {
    await app.stop();
    await pglite.exec(
      'truncate projects cascade; drop table if exists tessellation_job_locks;',
    );
  });

  it('is ready once the database is connected and migrated', async () => {
    const response = await fetch(`${health}/readyz`);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      checks: { postgres: { status: 'up' } },
    });
    const status = await app.get(Database).migrationStatus();
    expect(status).toEqual([
      expect.objectContaining({ name: '0001_projects.sql', state: 'applied' }),
      expect.objectContaining({ name: '0002_orm_schema.ts', state: 'applied' }),
    ]);
  });

  it('serves metrics on the health port, including request durations', async () => {
    await anonymous.get('/api/projects');

    const metrics = await (await fetch(`${health}/metrics`)).text();

    expect(metrics).toContain(
      'http_request_duration_seconds_count{method="GET",route="/api/projects",status="200"} 1',
    );
    expect(metrics).toContain('process_resident_memory_bytes');
  });

  it('creates and lists projects, without leaking internal fields', async () => {
    const response = await ada.post('/api/projects', { name: ' Launch ' });
    const created = await readJson(response, Project);

    expect(response.status).toBe(201);
    expect(response.headers.get('location')).toBe(
      `/api/projects/${created.id}`,
    );
    expect(created).toEqual({
      id: expect.any(String),
      name: 'Launch',
      owner: 'ada',
      createdAt: expect.any(String),
      taskCount: 0,
    });
    expect(await bodyOf(anonymous.get('/api/projects'))).toEqual([created]);
    expect(
      await bodyOf(anonymous.get(`/api/projects/${created.id}`)),
    ).not.toHaveProperty('auditTrail');

    const row = await app
      .get(Database)
      .from(projects)
      .findOne({ where: { id: created.id } });
    expect(row?.auditTrail).toEqual(['created by ada']);
  });

  it('requires an API key to make changes', async () => {
    const missing = await anonymous.post('/api/projects', { name: 'x' });
    const wrong = await anonymous.post(
      '/api/projects',
      { name: 'x' },
      { headers: { 'x-api-key': 'nope' } },
    );

    expect(missing.status).toBe(401);
    expect((await readJson(missing, Problem)).detail).toBe(
      'Authentication is required.',
    );
    expect(wrong.status).toBe(401);
    expect((await readJson(wrong, Problem)).detail).toBe(
      'The API key is not valid.',
    );
    expect(await bodyOf(grace.get('/api/me'))).toEqual({ name: 'grace' });
  });

  it('manages tasks under a project', async () => {
    const projectId = await createProject();
    const tasks = `/api/projects/${projectId}/tasks`;

    const response = await grace.post(tasks, { title: 'Write docs' });
    const task = await readJson(response, Task);
    expect(response.status).toBe(201);
    expect(task).toMatchObject({
      title: 'Write docs',
      done: false,
      createdBy: 'grace',
    });

    const updated = await readJson(
      ada.patch(`${tasks}/${task.id}`, { done: true }),
      Task,
    );
    expect(updated.done).toBe(true);

    expect(
      await bodyOf(anonymous.get(tasks, { query: { done: true } })),
    ).toHaveLength(1);
    expect(
      await bodyOf(anonymous.get(tasks, { query: { done: false } })),
    ).toHaveLength(0);
    expect(
      (await readJson(anonymous.get(`/api/projects/${projectId}`), Project))
        .taskCount,
    ).toBe(1);
  });

  it('enforces the task limit from config', async () => {
    const projectId = await createProject();
    const add = (): Promise<Response> =>
      ada.post(`/api/projects/${projectId}/tasks`, { title: 't' });

    await add();
    await add();
    const third = await add();

    expect(third.status).toBe(409);
    expect((await readJson(third, Problem)).detail).toBe(
      'A project can have at most 2 tasks.',
    );
  });

  it('validates input and reports missing resources', async () => {
    const badId = await anonymous.get('/api/projects/not-a-uuid');
    expect(badId.status).toBe(400);
    expect((await readJson(badId, Problem)).issues).toEqual([
      { in: 'params', path: 'projectId', message: 'Invalid UUID' },
    ]);

    const missing = await anonymous.get(`/api/projects/${crypto.randomUUID()}`);
    expect(missing.status).toBe(404);

    const emptyName = await ada.post('/api/projects', { name: '  ' });
    expect(emptyName.status).toBe(400);
    expect((await readJson(emptyName, Problem)).issues?.[0]).toMatchObject({
      in: 'body',
      path: 'name',
    });
  });

  it('answers the typed client built from its routes', async () => {
    const api = createClient<typeof projectRoutes | typeof meRoutes>(
      'http://example.test/api',
      { fetch: testFetch(app), headers: { 'x-api-key': ADA } },
    );

    const project = await api.post('/projects', { body: { name: 'Typed' } });
    const task = await api.post('/projects/:projectId/tasks', {
      params: { projectId: project.id },
      body: { title: 'Ship it' },
    });
    const found = await api.get('/projects/:projectId', {
      params: { projectId: project.id },
    });
    const missing = api.get('/projects/:projectId', {
      params: { projectId: crypto.randomUUID() },
    });

    expect(found).toMatchObject({ name: 'Typed', taskCount: 1 });
    expect(task).toMatchObject({ title: 'Ship it', done: false });
    expect(await api.get('/me')).toEqual({ name: 'ada' });
    await expect(missing).rejects.toBeInstanceOf(HttpClientError);
  });

  it('deletes projects', async () => {
    const projectId = await createProject();

    expect((await ada.delete(`/api/projects/${projectId}`)).status).toBe(204);
    expect((await anonymous.get(`/api/projects/${projectId}`)).status).toBe(
      404,
    );
  });

  it('limits how fast projects are created', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      statuses.push(
        (await ada.post('/api/projects', { name: `p${i}` })).status,
      );
    }

    expect(statuses.slice(0, 10).every((status) => status === 201)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('tags logs with the request id and the user', async () => {
    const response = await ada.post('/api/projects', { name: 'Logged' });
    const created = app.logs.find(
      (record) => record.message === 'Project created',
    );

    expect(created?.fields['requestId']).toBe(
      response.headers.get('x-request-id'),
    );
    expect(created?.fields['principal']).toBe('ada');
  });

  it('adds Server-Timing and CORS headers', async () => {
    const response = await anonymous.get('/api/projects', {
      headers: { origin: 'https://app.example.com' },
    });

    expect(response.headers.get('server-timing')).toMatch(
      /^app;dur=\d+\.\d\d$/,
    );
    expect(response.headers.get('access-control-allow-origin')).toBe(
      'https://app.example.com',
    );
  });

  it('documents the API, including its security', async () => {
    const spec = await readJson(
      anonymous.get('/docs/openapi.json'),
      OpenApiSpec,
    );

    expect(spec.info.title).toBe('Example Projects API');
    expect(Object.keys(spec.paths)).toEqual([
      '/api/projects',
      '/api/projects/{projectId}',
      '/api/projects/{projectId}/tasks',
      '/api/projects/{projectId}/tasks/{taskId}',
      '/api/me',
    ]);
    expect(spec.components.securitySchemes).toEqual({
      apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
    });
    expect(spec.paths['/api/me']['get'].security).toEqual([{ apiKey: [] }]);
    expect(Object.keys(spec.components.schemas).sort()).toEqual([
      'ProblemDetails',
      'Project',
      'Task',
    ]);
  });

  it('runs the project report job', async () => {
    await createProject();

    await app.get(Jobs).trigger('project-report');

    expect(
      app.logs.find((record) => record.message === 'Project report')?.fields,
    ).toMatchObject({
      job: 'project-report',
      projects: 1,
      tasks: 0,
    });
  });
});

describe('live updates', () => {
  it('pushes task events to WebSocket clients watching a project', async () => {
    const live = await createTestApplication({
      providers: appProviders(),
      config: {
        http: { port: 0, host: '127.0.0.1', transport: 'node' },
        postgres,
        auth: { apiKeys: { ada: ADA } },
      },
    });
    try {
      const server = live.get(HttpServer);
      const ada = testClient(live, { headers: { 'x-api-key': ADA } });
      const created = await ada.post('/api/projects', { name: 'Live' });
      const projectId = (await readJson(created, Project)).id;

      const client = new Client(
        `ws://127.0.0.1:${server.port}/api/projects/${projectId}/live`,
      );
      const event = new Promise<unknown>((resolve) =>
        client.once('message', (data) =>
          resolve(JSON.parse(new TextDecoder().decode(rawBytes(data)))),
        ),
      );
      await new Promise((resolve) => client.once('open', resolve));

      await ada.post(`/api/projects/${projectId}/tasks`, { title: 'Ship it' });

      expect(await event).toMatchObject({
        type: 'task.created',
        task: { title: 'Ship it' },
      });
      client.terminate();

      const missing = new Client(
        `ws://127.0.0.1:${server.port}/api/projects/${crypto.randomUUID()}/live`,
      );
      const status = await new Promise<number>((resolve) =>
        missing.once('unexpected-response', (_request, response) =>
          resolve(response.statusCode ?? 0),
        ),
      );
      expect(status).toBe(404);
      missing.on('error', () => undefined);
      missing.terminate();
    } finally {
      await live.stop();
      await pglite.exec('truncate projects cascade;');
    }
  });
});

function rawBytes(data: Buffer | ArrayBuffer | Buffer[]): Buffer | ArrayBuffer {
  return Array.isArray(data) ? Buffer.concat(data) : data;
}
