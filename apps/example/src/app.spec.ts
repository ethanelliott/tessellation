import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import {
  type Application,
  createApplication,
  HealthServer,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
  Scheduler,
} from '@tessellation/core';
import { HttpServer } from '@tessellation/http';
import { Database, sql } from '@tessellation/postgres';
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

import { appProviders } from './app.ts';

const ADA = 'ada-test-key';
const GRACE = 'grace-test-key';

let app: Application;
let health: string;
let logs: LogRecord[];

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

/** The response members these tests read, from any endpoint. */
interface Body {
  id?: string;
  detail?: string;
  done?: boolean;
  taskCount?: number;
  issues?: Record<string, unknown>[];
}

interface OpenApiSpec {
  info: { title: string };
  paths: Record<string, Record<string, { security?: unknown }>>;
  components: { schemas: object; securitySchemes?: unknown };
}

interface Response {
  status: number;
  body: Body;
  headers: Record<string, string>;
}

async function request(
  method: string,
  path: string,
  options: {
    body?: unknown;
    key?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  const response = await app.injector.get(HttpServer).request({
    method,
    path,
    headers: {
      ...(options.key === undefined ? {} : { 'x-api-key': options.key }),
      ...options.headers,
    },
    body: options.body,
  });
  const text = response.text();
  return {
    status: response.status,
    body: (text === '' ? {} : JSON.parse(text)) as Body,
    headers: response.headers,
  };
}

const api = (
  method: string,
  path: string,
  options?: Parameters<typeof request>[2],
): Promise<Response> => request(method, `/api${path}`, options);

async function createProject(name = 'Launch'): Promise<string> {
  const { body } = await api('POST', '/projects', { body: { name }, key: ADA });
  return body.id ?? '';
}

describe('example app', () => {
  beforeEach(async () => {
    logs = [];
    app = createApplication({
      providers: [
        ...appProviders(),
        provideConfigValues({
          http: {
            transport: 'none',
            cors: { origins: ['https://app.example.com'] },
            docs: { title: 'Example Projects API' },
          },
          health: { port: 0, host: '127.0.0.1' },
          postgres,
          auth: { apiKeys: { ada: ADA, grace: GRACE } },
          projects: { maxTasksPerProject: 2 },
          logging: { levels: { projects: 'debug' } },
        }),
        provide(LOG_SINK, {
          useValue: { write: (record) => logs.push(record) },
        }),
      ],
    });
    await app.start();
    health = `http://127.0.0.1:${app.injector.get(HealthServer).address?.port}`;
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
    const status = await app.injector
      .get(Database)
      .migrationStatus(postgres['migrations'] as string);
    expect(status).toEqual([
      expect.objectContaining({ name: '0001_projects.sql', state: 'applied' }),
    ]);
  });

  it('serves metrics on the health port, including request durations', async () => {
    await api('GET', '/projects');

    const metrics = await (await fetch(`${health}/metrics`)).text();

    expect(metrics).toContain(
      'http_request_duration_seconds_count{method="GET",route="/api/projects",status="200"} 1',
    );
    expect(metrics).toContain('process_resident_memory_bytes');
  });

  it('creates and lists projects, without leaking internal fields', async () => {
    const created = await api('POST', '/projects', {
      body: { name: ' Launch ' },
      key: ADA,
    });

    expect(created.status).toBe(201);
    expect(created.headers['location']).toBe(
      `/api/projects/${created.body.id}`,
    );
    expect(created.body).toEqual({
      id: expect.any(String),
      name: 'Launch',
      owner: 'ada',
      createdAt: expect.any(String),
      taskCount: 0,
    });
    expect((await api('GET', '/projects')).body).toEqual([created.body]);
    expect(
      (await api('GET', `/projects/${created.body.id}`)).body,
    ).not.toHaveProperty('auditTrail');

    const row = await app.injector
      .get(Database)
      .one<{ audit_trail: string[] }>(
        sql`select audit_trail from projects where id = ${created.body.id}`,
      );
    expect(row?.audit_trail).toEqual(['created by ada']);
  });

  it('requires an API key to make changes', async () => {
    const missing = await api('POST', '/projects', { body: { name: 'x' } });
    const wrong = await api('POST', '/projects', {
      body: { name: 'x' },
      key: 'nope',
    });

    expect(missing.status).toBe(401);
    expect(missing.body.detail).toBe('Authentication is required.');
    expect(wrong.status).toBe(401);
    expect(wrong.body.detail).toBe('The API key is not valid.');
    expect((await api('GET', '/me', { key: GRACE })).body).toEqual({
      name: 'grace',
    });
  });

  it('manages tasks under a project', async () => {
    const projectId = await createProject();

    const task = await api('POST', `/projects/${projectId}/tasks`, {
      body: { title: 'Write docs' },
      key: GRACE,
    });
    expect(task.status).toBe(201);
    expect(task.body).toMatchObject({
      title: 'Write docs',
      done: false,
      createdBy: 'grace',
    });

    const updated = await api(
      'PATCH',
      `/projects/${projectId}/tasks/${task.body.id}`,
      {
        body: { done: true },
        key: ADA,
      },
    );
    expect(updated.body.done).toBe(true);

    expect(
      (await api('GET', `/projects/${projectId}/tasks?done=true`)).body,
    ).toHaveLength(1);
    expect(
      (await api('GET', `/projects/${projectId}/tasks?done=false`)).body,
    ).toHaveLength(0);
    expect((await api('GET', `/projects/${projectId}`)).body.taskCount).toBe(1);
  });

  it('enforces the task limit from config', async () => {
    const projectId = await createProject();
    const add = (): Promise<Response> =>
      api('POST', `/projects/${projectId}/tasks`, {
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
    const badId = await api('GET', '/projects/not-a-uuid');
    expect(badId.status).toBe(400);
    expect(badId.body.issues).toEqual([
      { in: 'params', path: 'projectId', message: 'Invalid UUID' },
    ]);

    expect((await api('GET', `/projects/${crypto.randomUUID()}`)).status).toBe(
      404,
    );

    const emptyName = await api('POST', '/projects', {
      body: { name: '  ' },
      key: ADA,
    });
    expect(emptyName.status).toBe(400);
    expect(emptyName.body.issues?.[0]).toMatchObject({
      in: 'body',
      path: 'name',
    });
  });

  it('deletes projects', async () => {
    const projectId = await createProject();

    expect(
      (await api('DELETE', `/projects/${projectId}`, { key: ADA })).status,
    ).toBe(204);
    expect((await api('GET', `/projects/${projectId}`)).status).toBe(404);
  });

  it('limits how fast projects are created', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      statuses.push(
        (await api('POST', '/projects', { body: { name: `p${i}` }, key: ADA }))
          .status,
      );
    }

    expect(statuses.slice(0, 10).every((status) => status === 201)).toBe(true);
    expect(statuses[10]).toBe(429);
  });

  it('tags logs with the request id and the user', async () => {
    const response = await api('POST', '/projects', {
      body: { name: 'Logged' },
      key: ADA,
    });
    const created = logs.find((record) => record.message === 'Project created');

    expect(created?.fields['requestId']).toBe(response.headers['x-request-id']);
    expect(created?.fields['principal']).toBe('ada');
  });

  it('adds Server-Timing and CORS headers', async () => {
    const response = await api('GET', '/projects', {
      headers: { origin: 'https://app.example.com' },
    });

    expect(response.headers['server-timing']).toMatch(/^app;dur=\d+\.\d\d$/);
    expect(response.headers['access-control-allow-origin']).toBe(
      'https://app.example.com',
    );
  });

  it('documents the API, including its security', async () => {
    const spec = (await request('GET', '/docs/openapi.json'))
      .body as OpenApiSpec;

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

    await app.injector.get(Scheduler).trigger('project-report');

    expect(
      logs.find((record) => record.message === 'Project report')?.fields,
    ).toMatchObject({
      job: 'project-report',
      projects: 1,
      tasks: 0,
    });
  });
});

describe('live updates', () => {
  it('pushes task events to WebSocket clients watching a project', async () => {
    const live = createApplication({
      providers: [
        ...appProviders(),
        provideConfigValues({
          http: { port: 0, host: '127.0.0.1', transport: 'node' },
          health: { port: 0, host: '127.0.0.1' },
          postgres,
          auth: { apiKeys: { ada: ADA } },
        }),
      ],
    });
    await live.start();
    try {
      const server = live.injector.get(HttpServer);
      const created = await server.request({
        method: 'POST',
        path: '/api/projects',
        headers: { 'x-api-key': ADA },
        body: { name: 'Live' },
      });
      const projectId = created.json<{ id: string }>().id;

      const client = new Client(
        `ws://127.0.0.1:${server.port}/api/projects/${projectId}/live`,
      );
      const event = new Promise<unknown>((resolve) =>
        client.once('message', (data) =>
          resolve(JSON.parse(new TextDecoder().decode(rawBytes(data)))),
        ),
      );
      await new Promise((resolve) => client.once('open', resolve));

      await server.request({
        method: 'POST',
        path: `/api/projects/${projectId}/tasks`,
        headers: { 'x-api-key': ADA },
        body: { title: 'Ship it' },
      });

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
