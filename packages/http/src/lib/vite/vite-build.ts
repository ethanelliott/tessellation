import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { inject, Logger } from '@tessellation/core';

import { statIfPresent } from '../files/file.js';
import { StaticDirectory } from '../files/static-files.js';
import { html, type Html } from '../html.js';
import type { ForwardContext } from '../proxy.js';
import type { Reply } from '../reply.js';
import type { ViteSettings } from './config.js';
import type { WebApp } from './web-app.js';

interface Chunk {
  readonly file: string;
  readonly css?: readonly string[];
  readonly imports?: readonly string[];
}

type Manifest = Readonly<Partial<Record<string, Chunk>>>;

const MANIFEST = '.vite/manifest.json';

export class ViteBuild implements WebApp {
  private readonly log = inject(Logger).child('vite');
  private readonly directory: string;
  private readonly pages: StaticDirectory;
  private readonly assets: StaticDirectory;
  private manifest: Promise<Manifest> | undefined;

  constructor(private readonly settings: ViteSettings) {
    this.directory = resolve(settings.root, settings.outDir);
    const root = this.directory;
    this.pages = new StaticDirectory({ root, fallback: 'index.html' });
    this.assets = new StaticDirectory({
      root,
      maxAge: '365d',
      immutable: true,
      index: false,
    });
  }

  async start(): Promise<void> {
    const found = await Promise.all(
      ['index.html', MANIFEST].map((file) =>
        statIfPresent(join(this.directory, file)),
      ),
    );
    if (found.every((stats) => stats === undefined)) {
      this.log.warn(
        'The web app has not been built. Run "vite build", or set vite.dev to serve its sources.',
        { directory: this.directory },
      );
    }
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  serve({ request }: ForwardContext, file: string): Promise<Reply> {
    const { assetsDir } = this.settings;
    return file.startsWith(`${assetsDir}/`)
      ? this.assets.serve(file, request)
      : this.pages.serve(file, request);
  }

  async tags(entry: string): Promise<Html> {
    this.manifest ??= this.readManifest();
    const manifest = await this.manifest;
    const chunk = manifest[entry];
    if (chunk === undefined) {
      throw new Error(
        `${entry} is not in Vite's manifest. Add it to build.rolldownOptions.input in the Vite config.`,
      );
    }
    const imported = importsOf(chunk, manifest);
    const styles = new Set([...imported, chunk].flatMap(({ css = [] }) => css));
    return html`${[...styles].map(
        (file) => html`<link rel="stylesheet" href="${this.url(file)}" />`,
      )}
      <script type="module" src="${this.url(chunk.file)}"></script>
      ${imported.map(
        ({ file }) =>
          html`<link rel="modulepreload" href="${this.url(file)}" />`,
      )}`;
  }

  private url(file: string): string {
    return `${this.settings.path.replace(/\/$/, '')}/${file}`;
  }

  private async readManifest(): Promise<Manifest> {
    const path = join(this.directory, MANIFEST);
    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- vite build writes this file.
      return JSON.parse(await readFile(path, 'utf8')) as Manifest;
    } catch (error) {
      throw new Error(
        `Could not read ${path}. Set build.manifest to true in the Vite config, and run "vite build".`,
        { cause: error },
      );
    }
  }
}

function importsOf(chunk: Chunk, manifest: Manifest): Chunk[] {
  const found = new Set<Chunk>();
  const visit = ({ imports = [] }: Chunk): void => {
    for (const name of imports) {
      const next = manifest[name];
      if (next !== undefined && !found.has(next)) {
        found.add(next);
        visit(next);
      }
    }
  };
  visit(chunk);
  return [...found];
}
