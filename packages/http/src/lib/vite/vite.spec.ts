import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type Application,
  createApplication,
  LOG_SINK,
  type LogRecord,
  provide,
  provideConfigValues,
} from '@tessellation/core';
import { build } from 'vite';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import WebSocket from 'ws';

import {
  html,
  HttpServer,
  provideHttp,
  provideRoutes,
  routes,
} from '../../index.js';
import { testTransports } from '../../test-support/transports.js';
import { provideVite, viteTags } from '../../vite.js';

const TRANSPORTS = await testTransports();

const FILES = {
  'index.html':
    '<!doctype html><title>Shop</title><script type="module" src="/src/main.ts"></script>',
  'vite.config.ts': `export default {
    build: { manifest: true, rolldownOptions: { input: ['index.html', 'src/main.ts', 'src/admin.ts'] } },
  };`,
  'src-main.ts': `import './style.css'; import { shared } from './shared.ts'; console.log(shared as string);`,
  'src-admin.ts': `import { shared } from './shared.ts'; console.log('admin', shared as string);`,
  'src-shared.ts': `import './shared.css'; export const shared: string = 'shared';`,
  'src-style.css': 'body { color: red; }',
  'src-shared.css': 'p { color: blue; }',
};

const HTML = { accept: 'text/html' };

let root: string;
const apps: Application[] = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'web-'));
  for (const [name, content] of Object.entries(FILES)) {
    const file = join(root, name.replace('-', '/'));
    await writeFile(join(root, 'content'), content);
    await cp(join(root, 'content'), file);
  }
  await build({ root, logLevel: 'silent' });
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.stop()));
});

afterAll(() => rm(root, { recursive: true }));

async function start(
  values: Parameters<typeof provideVite>[0],
  transport = 'node',
): Promise<{
  url: string;
  text: (path: string, headers?: Record<string, string>) => Promise<string>;
  logs: LogRecord[];
}> {
  const logs: LogRecord[] = [];
  const app = createApplication({
    providers: [
      provideConfigValues({ http: { transport, port: 0, host: '127.0.0.1' } }),
      provide(LOG_SINK, { useValue: { write: (record) => logs.push(record) } }),
      provideHttp({ prefix: '/api' }),
      provideRoutes(
        routes('/', (r) => [
          r.get('/orders', { handler: () => ['order'] }),
          r.get('/checkout', {
            handler: async () =>
              html`<head>
                ${await viteTags('src/main.ts')}
              </head>`,
          }),
          r.get('/unknown-entry', { handler: () => viteTags('src/nope.ts') }),
        ]),
      ),
      provideVite({ root, ...values }),
    ],
  });
  apps.push(app);
  await app.start();
  const url = `http://127.0.0.1:${app.get(HttpServer).port}`;
  const text = async (
    path: string,
    headers: Record<string, string> = {},
  ): Promise<string> => (await fetch(`${url}${path}`, { headers })).text();
  return { url, text, logs };
}

describe('what vite build made', () => {
  it('is served beside the API, with an index for the paths of the app', async () => {
    const { url, text } = await start({});
    expect(await text('/api/orders')).toBe('["order"]');
    const page = await text('/', HTML);
    expect(await text('/orders/7', HTML)).toBe(page);
    expect((await fetch(`${url}/orders/7`)).status).toBe(404);

    const [, script] = /src="(\/assets\/[^"]+)"/.exec(page) ?? [];
    const asset = await fetch(`${url}${script}`);
    expect(asset.headers.get('content-type')).toContain('javascript');
    expect(asset.headers.get('cache-control')).toBe(
      'public, max-age=31536000, immutable',
    );
    const missing = await fetch(`${url}/assets/old.js`, { headers: HTML });
    expect(missing.status).toBe(404);
    const index = await fetch(url, { headers: HTML });
    expect(index.headers.get('cache-control')).toContain('max-age=0');
    expect(index.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('gives pages made on the server their tags', async () => {
    const { url, text } = await start({});
    const page = await text('/api/checkout');
    expect(
      page.match(/<link rel="stylesheet" href="[^"]+\.css"/g),
    ).toHaveLength(2);
    expect(page).toMatch(/<script type="module" src="\/assets\/main-/);
    expect(page).toMatch(/<link rel="modulepreload" href="\/assets\/shared-/);
    expect((await fetch(`${url}/api/unknown-entry`)).status).toBe(500);
  });

  it('is missed at the start', async () => {
    const { logs } = await start({ outDir: 'nowhere' });
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        message: expect.stringContaining('has not been built') as unknown,
      }),
    );
  });
});

describe.each(TRANSPORTS)('the sources over %s', (transport) => {
  it('are served through Vite, with hot reloading', async () => {
    const { text } = await start({ dev: true }, transport);
    expect(await text('/api/orders')).toBe('["order"]');
    const page = await text('/orders/7', HTML);
    expect(page).toContain('<title>Shop</title>');
    expect(page).toContain('/@vite/client');
    const script = await text('/src/main.ts');
    expect(script).toContain('/src/shared.ts');
    expect(script).not.toContain('as string');
    expect(
      await text('/src/style.css?direct', { accept: 'text/css' }),
    ).toContain('color: red');
    const tags = await text('/api/checkout');
    expect(tags).toContain('src="/@vite/client"');
    expect(tags).toMatch(/src="\/src\/main\.ts/);

    const client = await text('/@vite/client');
    const [, port] = /hmrPort = (\d+)/.exec(client) ?? [];
    const [, token] = /wsToken = "([^"]+)"/.exec(client) ?? [];
    const socket = new WebSocket(
      `ws://localhost:${port}/?token=${token}`,
      'vite-hmr',
      { origin: 'http://localhost:3000' },
    );
    const messages: string[] = [];
    socket.on('message', (data: Buffer) => messages.push(data.toString()));
    await vi.waitFor(() => expect(messages[0]).toContain('connected'));
    await writeFile(join(root, 'src/style.css'), 'body { color: green; }');
    await vi.waitFor(() => expect(messages.at(-1)).toContain('style.css'), {
      timeout: 5000,
    });
    socket.close();
    await writeFile(join(root, 'src/style.css'), FILES['src-style.css']);
  });
});
