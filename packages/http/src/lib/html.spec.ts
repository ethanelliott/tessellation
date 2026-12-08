import {
  type Application,
  createApplication,
  provideConfigValues,
} from '@tessellation/core';
import { afterEach, describe, expect, it } from 'vitest';

import {
  html,
  type Html,
  HttpServer,
  provideHttp,
  provideRoutes,
  reply,
  routes,
  type RouteTree,
  sse,
} from '../index.js';

const apps: Application[] = [];

afterEach(async () => {
  await Promise.allSettled(apps.splice(0).map((app) => app.stop()));
});

async function start(
  tree: RouteTree,
  http: Record<string, unknown> = {},
): Promise<HttpServer> {
  const app = createApplication({
    providers: [
      provideConfigValues({
        http: { transport: 'none', etag: true, ...http },
        logging: { level: 'error' },
      }),
      provideRoutes(tree),
      provideHttp(),
    ],
  });
  apps.push(app);
  await app.start();
  return app.injector.get(HttpServer);
}

describe('html', () => {
  it('escapes interpolated text, in content and in attributes', () => {
    const name = `<script>alert("x")</script> & 'friends'`;

    expect(html`<p title="${name}">${name}</p>`.value).toBe(
      '<p title="&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;friends&#39;">&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;friends&#39;</p>',
    );
  });

  it('keeps fragments, renders lists, and leaves out empty values', () => {
    const item = (label: string): Html => html`<li>${label}</li>`;
    const link = (user?: string): Html | undefined =>
      user === undefined ? undefined : html`<a>${user}</a>`;
    const items = ['a<b', 'c'].map(item);
    const list = html`<ul>
      ${items}
    </ul>`;
    const empty = [null, undefined, link(), true, false];

    expect(list.value.replaceAll(/>\s+</g, '><')).toBe(
      '<ul><li>a&lt;b</li><li>c</li></ul>',
    );
    expect(html`${new Set([1, 2n])}${empty}`.value).toBe('12');
    expect(String(list)).toBe(list.value);
    expect(JSON.stringify({ list })).toBe(JSON.stringify({ list: list.value }));
  });

  it('renders dates, and trusted markup only through unsafe()', () => {
    const at = new Date('2026-12-07T10:00:00.000Z');

    expect(html`${at}${html.unsafe('<hr>')}`.value).toBe(
      '2026-12-07T10:00:00.000Z<hr>',
    );
  });

  it('refuses values that would render as nonsense', () => {
    expect(() => html`${{ name: 'x' }}`).toThrow(
      'html`...` cannot render an instance of Object',
    );
    expect(() => html`${Promise.resolve('x')}`).toThrow('await promises first');
  });
});

describe('html replies', () => {
  it('sends html as text/html, with validators and any status', async () => {
    const server = await start(
      routes('/', (r) => [
        r.get('/hello/:name', {
          handler: ({ params }) => html`<h1>Hello, ${params.name}</h1>`,
        }),
        r.get('/missing', {
          handler: () => reply(404, html`<h1>Not here</h1>`),
        }),
      ]),
    );

    const page = await server.request({ path: '/hello/%3Cb%3E' });
    const again = await server.request({
      path: '/hello/%3Cb%3E',
      headers: { 'if-none-match': page.headers['etag'] ?? '' },
    });
    const missing = await server.request({ path: '/missing' });

    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.text()).toBe('<h1>Hello, &lt;b&gt;</h1>');
    expect(again.status).toBe(304);
    expect(missing.status).toBe(404);
    expect(missing.text()).toBe('<h1>Not here</h1>');
  });

  it('compresses large pages', async () => {
    const rows = Array.from(
      { length: 200 },
      (_, index) =>
        html`<tr>
          <td>${index}</td>
        </tr>`,
    );
    const server = await start(
      routes('/', (r) => [
        r.get('/table', {
          handler: () =>
            html`<table>
              ${rows}
            </table>`,
        }),
      ]),
      { compression: { enabled: true } },
    );

    const response = await server.request({
      path: '/table',
      headers: { 'accept-encoding': 'gzip' },
    });

    expect(response.headers['content-encoding']).toBe('gzip');
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
  });

  it('sends html fragments as server-sent event data', async () => {
    const server = await start(
      routes('/', (r) => [
        r.get('/updates', {
          handler: () =>
            sse(
              (async function* () {
                yield { event: 'row', data: html`<li>${'a & b'}</li>` };
              })(),
              { heartbeat: 0 },
            ),
        }),
      ]),
    );

    const response = await server.request({ path: '/updates' });

    expect(response.text()).toContain(
      'event: row\ndata: <li>a &amp; b</li>\n\n',
    );
  });
});
