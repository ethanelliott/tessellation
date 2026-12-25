import { createServer as createSocket } from 'node:net';
import { resolve } from 'node:path';

import { inject, Logger } from '@tessellation/core';
import type { createServer, ViteDevServer } from 'vite';

import { html, type Html } from '../html.js';
import { forward, type ForwardContext } from '../proxy.js';
import type { Reply } from '../reply.js';
import type { ViteSettings } from './config.js';
import type { WebApp } from './web-app.js';

const HOST = '127.0.0.1';
const PORTS_TO_TRY = 50;
const REQUEST_HEADERS = ['referer', 'sec-fetch-dest', 'sec-fetch-mode'];

export class ViteServer implements WebApp {
  private readonly log = inject(Logger).child('vite');
  private server: ViteDevServer | undefined;
  private origin = '';

  constructor(private readonly settings: ViteSettings) {}

  async start(): Promise<void> {
    const create = await loadVite();
    const { root, path } = this.settings;
    const port = await freePort(this.settings.port);
    const { log } = this;
    this.server = await create({
      root: resolve(root),
      base: path.endsWith('/') ? path : `${path}/`,
      clearScreen: false,
      customLogger: {
        hasWarned: false,
        hasErrorLogged: () => false,
        clearScreen: () => undefined,
        info: (message) => log.debug(message),
        warn: (message) => log.warn(message),
        warnOnce: (message) => log.warn(message),
        error: (message) => log.error(message),
      },
      server: {
        host: HOST,
        port,
        strictPort: true,
        ws: { host: 'localhost', clientPort: port },
      },
    });
    await this.server.listen();
    this.origin = `http://${HOST}:${port}`;
    log.info('Serving the web app from its sources', { root, path });
  }

  async close(): Promise<void> {
    await this.server?.close();
  }

  async serve(context: ForwardContext): Promise<Reply> {
    const { path, queryString } = context.request;
    const query = queryString === '' ? '' : `?${queryString}`;
    return forward(context, `${this.origin}${path}${query}`, {
      requestHeaders: REQUEST_HEADERS,
    });
  }

  async tags(entry: string): Promise<Html> {
    if (this.server === undefined) {
      throw new Error('The Vite server has not started.');
    }
    const { base } = this.server.config;
    const page = html`<script
      type="module"
      src="${`${base}${entry}`}"
    ></script>`;
    return html.unsafe(
      await this.server.transformIndexHtml(base, page.toString()),
    );
  }
}

async function loadVite(): Promise<typeof createServer> {
  try {
    const vite = await import('vite');
    return vite.createServer;
  } catch (error) {
    throw new Error(
      'vite.dev needs Vite. Install it as a development dependency: vite',
      { cause: error },
    );
  }
}

async function freePort(first: number): Promise<number> {
  for (let port = first; port < first + PORTS_TO_TRY; port += 1) {
    if (await isFree(port)) {
      return port;
    }
  }
  throw new Error(`No port from ${first} on is free for Vite's server.`);
}

function isFree(port: number): Promise<boolean> {
  return new Promise((resolved) => {
    const socket = createSocket();
    socket.once('error', () => resolved(false));
    socket.listen(port, HOST, () => socket.close(() => resolved(true)));
  });
}
